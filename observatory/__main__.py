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


def _open_archive_if_present():
    """Open the archive only when it exists, so fixtures never create one."""
    from .archive import ArchiveConfig, connect_archive

    config = ArchiveConfig.from_env()
    return connect_archive(config.path) if config.path.exists() else None


def _archive_tick(db, now):
    """Flush authorized rows into the private archive; never break collection."""
    from .archive import ArchiveConfig, connect_archive, flush

    try:
        config = ArchiveConfig.from_env(now)
        if not config.enabled:
            return
        archive_db = connect_archive(config.path)
        try:
            summary = flush(db, archive_db, now=now, config=config)
            log("archive_flush", **summary)
        finally:
            archive_db.close()
    except Exception as exc:  # noqa: BLE001 - archival must not halt ingestion
        log("archive_error", reason=type(exc).__name__)


def main():
    p = argparse.ArgumentParser()
    p.add_argument(
        "command",
        choices=[
            "tick",
            "status",
            "audit",
            "export",
            "purge",
            "controls",
            "licensing",
            "archive",
            "verify-archive",
            "research",
            "delete-licensed",
        ],
    )
    p.add_argument("--confirm-delete-observations", action="store_true")
    p.add_argument("--dry-run", action="store_true", default=False)
    args = p.parse_args()
    if args.command == "purge" and not args.confirm_delete_observations:
        p.error("purge requires --confirm-delete-observations")
    load_dotenv(ROOT / ".env", interpolate=False)
    if args.command == "licensing":
        from .licensing import licensing_state

        log("licensing", **licensing_state())
        return
    if args.command == "delete-licensed":
        from .deletion import (
            CONFIRMATION_PHRASE,
            deletion_plan,
            execute_deletion,
        )

        db = connect()
        archive_db = _open_archive_if_present()
        plan = deletion_plan(db=db, archive_db=archive_db)
        if args.dry_run or not args.confirm_delete_observations:
            log("deletion_dry_run", **plan)
            print(
                "Dry run only. Re-run with --confirm-delete-observations to delete "
                f"licensed local storage (phrase: {CONFIRMATION_PHRASE})."
            )
            return
        result = execute_deletion(
            confirm=CONFIRMATION_PHRASE, db=db, archive_db=archive_db
        )
        log("deletion_executed", **result)
        return
    db = connect()
    if args.command in ("archive", "verify-archive"):
        from .archive import (
            ArchiveConfig,
            connect_archive,
            flush,
            stats,
            verify,
        )

        config = ArchiveConfig.from_env()
        archive_db = connect_archive(config.path)
        if args.command == "archive":
            log("archive_flush", **flush(db, archive_db, config=config))
            log("archive_stats", **stats(archive_db))
        else:
            log("archive_verify", **verify(archive_db))
        return
    if args.command == "research":
        from .archive import ArchiveConfig, connect_archive
        from .research import run_licensed_research

        config = ArchiveConfig.from_env()
        if config.enabled and config.path.exists():
            source = connect_archive(config.path)
            tables = {
                "pools_table": "archived_pools",
                "observations_table": "archived_observations",
            }
        else:
            source = db
            tables = {}
        log("licensed_research", **run_licensed_research(source, **tables))
        return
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
            _archive_tick(db, time.time())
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
