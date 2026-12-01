import argparse
import fcntl
import time

from dotenv import load_dotenv

from .api import API, EXPIRY, FetchError
from .ingest import tick
from .store import (
    PRIVATE,
    ROOT,
    SLOT,
    Budget,
    connect,
    lease_allows,
    log,
    prune,
    utc,
)


def main():
    p = argparse.ArgumentParser()
    p.add_argument(
        "command", choices=["tick", "status", "audit", "export", "purge", "controls"]
    )
    p.add_argument("--confirm-delete-observations", action="store_true")
    args = p.parse_args()
    if args.command == "purge" and not args.confirm_delete_observations:
        p.error("purge requires --confirm-delete-observations")
    load_dotenv(ROOT / ".env", interpolate=False)
    db = connect()
    if args.command == "status":
        counts = {
            t: db.execute(f"SELECT count(*) FROM {t}").fetchone()[0]
            for t in ("pools", "observations", "checkpoints", "gaps", "stream")
        }
        last = db.execute("SELECT max(received) FROM observations").fetchone()[0]
        latest = db.execute(
            "SELECT max(received) FROM observations WHERE source='snapshot'"
        ).fetchone()[0]
        counts["last_snapshot"] = utc(latest) if latest else None
        counts["snapshot_stale"] = not latest or time.time() - latest > 1800
        counts["rejected_rows"] = db.execute(
            "SELECT coalesce(sum(invalid),0) FROM checkpoints"
        ).fetchone()[0]
        counts["omitted_pools"] = db.execute(
            "SELECT coalesce(sum(missing),0) FROM checkpoints"
        ).fetchone()[0]
        counts["selected"] = (
            db.execute("SELECT sum(selected) FROM pools").fetchone()[0] or 0
        )
        counts["reserved_31d"] = db.execute(
            "SELECT coalesce(sum(credits),0) FROM requests WHERE at>?",
            (time.time() - 31 * 86400,),
        ).fetchone()[0]
        counts["consumed_200_31d"] = db.execute(
            "SELECT coalesce(sum(credits),0) FROM requests WHERE at>? AND status='200'",
            (time.time() - 31 * 86400,),
        ).fetchone()[0]
        counts["stream_reserved_31d"] = db.execute(
            "SELECT coalesce(sum(credits),0) FROM requests WHERE at>? AND status='data'",
            (time.time() - 31 * 86400,),
        ).fetchone()[0]
        counts["uncertain_31d"] = db.execute(
            "SELECT coalesce(sum(credits),0) FROM requests WHERE at>? AND status IN ('reserved','transport','expired_before_send')",
            (time.time() - 31 * 86400,),
        ).fetchone()[0]
        lease_row = db.execute(
            "SELECT owner,fencing_token,active_from_slot FROM collector_lease WHERE id=1"
        ).fetchone()
        counts["lease"] = dict(lease_row) if lease_row else None
        counts["requests_24h"] = [
            dict(r)
            for r in db.execute(
                """
            SELECT provider,status,count(*) AS attempts,sum(credits) AS reserved FROM requests
            WHERE at>? GROUP BY provider,status ORDER BY provider,status""",
                (time.time() - 86400,),
            )
        ]
        log(
            "status",
            last=utc(last) if last else None,
            stale=not last or time.time() - last > 1800,
            **counts,
        )
        return
    lockfile = "audit.lock" if args.command in ("controls", "audit") else "writer.lock"
    with (PRIVATE / lockfile).open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            log("writer_busy")
            return
        if args.command == "purge":
            from .governance import erase_observations

            with (PRIVATE / "audit.lock").open("a") as audit_lock:
                fcntl.flock(audit_lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                erase_observations(db)
            log("observations_erased")
            return
        if args.command == "tick" and time.time() >= EXPIRY:
            from .governance import expire_promotion

            with (PRIVATE / "audit.lock").open("a") as audit_lock:
                fcntl.flock(audit_lock, fcntl.LOCK_EX)
                expire_promotion(db, time.time())
        if lockfile == "writer.lock":
            prune(db, time.time())
        if args.command == "export":
            from .export import export

            export(db)
            return
        api = API(db)
        try:
            if args.command == "audit":
                from .audit import audit

                audit(api)
            elif args.command == "controls":
                from .audit import controls

                controls(api)
            else:
                slot = int(time.time()) // SLOT * SLOT
                allowed, lease = lease_allows(db, "local-mac", slot)
                if not allowed:
                    log(
                        "lease_fenced",
                        collector="local-mac",
                        slot=slot,
                        owner=lease["owner"] if lease else None,
                        active_from_slot=lease["active_from_slot"] if lease else None,
                    )
                    return
                if api.provider == "public" and time.time() >= EXPIRY:
                    log("offline", reason="premium_window_closed")
                    return
                from .stream import scheduled

                if api.provider == "pro":
                    api.check_headroom()
                if not tick(api):
                    raise SystemExit(1)
                scheduled(api, time.time())
        except (Budget, FetchError) as exc:
            log("collection_paused", reason=str(exc))
            raise SystemExit(1) from None
        finally:
            api.client.close()


if __name__ == "__main__":
    main()
