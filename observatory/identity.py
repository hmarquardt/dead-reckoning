"""Population hierarchy, canonical asset classification, and mint-level deduplication.

Hierarchy:
  Network -> TokenMint -> TradingPool (DexProtocol + QuoteAsset)
          -> Observation -> CohortMembership -> LifecycleEvent

Preserves strict separation between:
  - token creation (unknown unless verified from finalized Solana mint init tx)
  - pool creation (provider-reported timestamp)
  - first discovered observation (station receipt time)
  - first cohort admission (lottery/pilot selection frame)
"""

from collections import defaultdict
from dataclasses import dataclass

from .governance import PROVENANCE_LICENSED_WORKING_CACHE

NETWORK_SOLANA_MAINNET = "solana-mainnet"

# Canonical Solana mainnet reference mints (case-sensitive base58).
CANONICAL_MINTS: dict[str, tuple[str, str]] = {
    "So11111111111111111111111111111111111111112": ("wSOL", "native_wrapped_sol"),
    "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v": ("USDC", "major_stablecoin"),
    "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB": ("USDT", "major_stablecoin"),
    "USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB": ("USD1", "major_stablecoin"),
    "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo": ("PYUSD", "major_stablecoin"),
    "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn": ("JitoSOL", "liquid_staking_sol"),
    "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So": ("mSOL", "liquid_staking_sol"),
}

PROTECTED_SYMBOLS: dict[str, set[str]] = {
    "SOL": {"So11111111111111111111111111111111111111112"},
    "WSOL": {"So11111111111111111111111111111111111111112"},
    "USDC": {"EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"},
    "USDT": {"Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"},
    "USD1": {"USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB"},
    "PYUSD": {"2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo"},
    "JITOSOL": {"J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn"},
    "MSOL": {"mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So"},
}

DEX_FAMILIES: dict[str, str] = {
    "pump-fun": "launchpad_bonding_curve",
    "raydium-launchlab": "launchpad_bonding_curve",
    "meteora-dbc": "launchpad_bonding_curve",
    "stonkfun": "launchpad_bonding_curve",
    "pumpswap": "amm_spot",
    "raydium": "amm_spot",
    "raydium-cpmm": "amm_spot",
    "raydium-clmm": "clmm_dlmm",
    "meteora-damm-v2": "amm_spot",
    "meteora-dlmm": "clmm_dlmm",
    "orca": "clmm_dlmm",
    "whirlpool": "clmm_dlmm",
}


@dataclass(frozen=True)
class Network:
    network_id: str = NETWORK_SOLANA_MAINNET
    chain: str = "solana"


@dataclass(frozen=True)
class DexProtocol:
    dex_id: str
    family: str


@dataclass(frozen=True)
class QuoteAsset:
    mint: str
    asset_class: str
    canonical_symbol: str | None


@dataclass(frozen=True)
class TokenMint:
    network_id: str
    mint: str
    canonical_symbol: str | None
    asset_class: str
    token_created_at: float | None = None
    token_creation_provenance: str = "unknown"
    reported_symbol: str | None = None
    impersonation_risk: bool = False
    metadata_complete: bool = False


@dataclass(frozen=True)
class TradingPool:
    network_id: str
    pool: str
    base_mint: str
    quote_asset: QuoteAsset
    dex: DexProtocol
    pool_created_at: float | None
    first_discovered_at: float
    first_admitted_at: float | None
    admission_frame: int
    admission_page: str
    provenance_tier: str = PROVENANCE_LICENSED_WORKING_CACHE


@dataclass(frozen=True)
class ObservationRecord:
    slot: int
    pool: str
    source: str
    provider: str
    received: float
    request_id: int
    schema_version: int
    liquidity: float | None
    price: float | None
    volume_h1: float | None
    buys_h1: int | None
    sells_h1: int | None


@dataclass(frozen=True)
class CohortMembership:
    cohort_id: str
    pool: str
    base_mint: str
    frame: int
    stratum: str
    selected: bool
    eligible_n: int
    selected_k: int
    within_frame_inclusion_prob: float | None
    pilot: bool


@dataclass(frozen=True)
class LifecycleEvent:
    subject_type: str
    subject_id: str
    rule_version: str
    from_state: str | None
    to_state: str
    event_slot: int
    confirmed_at: float
    explanation: str


@dataclass(frozen=True)
class MintSlotAggregate:
    slot: int
    base_mint: str
    known_pool_count: int
    observed_pool_count: int
    missing_pool_count: int
    venue_count: int
    primary_pool: str | None
    total_liquidity_usd: float | None
    has_unknown_reserve_pool: bool
    total_volume_h1_usd: float | None
    total_buys_h1: int | None
    total_sells_h1: int | None
    partial_coverage: bool


def classify_dex(dex_id: str) -> DexProtocol:
    return DexProtocol(dex_id=dex_id, family=DEX_FAMILIES.get(dex_id, "other"))


def classify_quote_asset(mint: str) -> QuoteAsset:
    if mint in CANONICAL_MINTS:
        sym, cls = CANONICAL_MINTS[mint]
        return QuoteAsset(mint=mint, asset_class=cls, canonical_symbol=sym)
    return QuoteAsset(
        mint=mint, asset_class="exotic_non_canonical", canonical_symbol=None
    )


def detect_symbol_impersonation(mint: str, reported_symbol: str | None) -> bool:
    if not reported_symbol:
        return False
    norm = reported_symbol.strip().upper().lstrip("$")
    allowed = PROTECTED_SYMBOLS.get(norm)
    return allowed is not None and mint not in allowed


def build_token_mint(
    mint: str,
    reported_symbol: str | None = None,
    token_created_at: float | None = None,
    token_creation_provenance: str = "unknown",
    decimals: int | None = None,
) -> TokenMint:
    sym, cls = CANONICAL_MINTS.get(mint, (None, "long_tail_token"))
    return TokenMint(
        network_id=NETWORK_SOLANA_MAINNET,
        mint=mint,
        canonical_symbol=sym,
        asset_class=cls,
        token_created_at=token_created_at,
        token_creation_provenance=token_creation_provenance,
        reported_symbol=reported_symbol,
        impersonation_risk=detect_symbol_impersonation(mint, reported_symbol),
        metadata_complete=(reported_symbol is not None and decimals is not None),
    )


def find_symbol_collisions(mints: list[TokenMint]) -> dict[str, list[str]]:
    """Return normalized symbols shared by two or more distinct Solana mint addresses."""
    by_symbol: dict[str, set[str]] = defaultdict(set)
    for m in mints:
        sym = m.reported_symbol or m.canonical_symbol
        if sym:
            by_symbol[sym.strip().upper().lstrip("$")].add(m.mint)
    return {sym: sorted(addrs) for sym, addrs in by_symbol.items() if len(addrs) > 1}


def deduplicate_slot_observations(
    rows: list[ObservationRecord],
) -> dict[tuple[int, str], ObservationRecord]:
    """Select at most one canonical observation per (slot, pool), preferring 'snapshot'."""
    best: dict[tuple[int, str], ObservationRecord] = {}
    for obs in rows:
        key = (obs.slot, obs.pool)
        cur = best.get(key)
        if cur is None:
            best[key] = obs
            continue
        obs_rank = (obs.source == "snapshot", obs.received)
        cur_rank = (cur.source == "snapshot", cur.received)
        if obs_rank > cur_rank:
            best[key] = obs
    return best


def aggregate_mint_panel(
    pools: list[TradingPool],
    observations: list[ObservationRecord],
    slot: int,
) -> list[MintSlotAggregate]:
    """Aggregate pool-level observations to distinct token mints at a slot without double-counting.

    Rules:
      - Each pool is counted at most once per slot (snapshot preferred over discovery).
      - Only pools discovered at or before `slot` belong to the mint's known pool set.
      - Unknown liquidity on any observed pool sets `has_unknown_reserve_pool=True` rather
        than silently treating null as zero; total_liquidity_usd sums known reserves and is
        None if no observed pool reports reserve_in_usd.
      - Disappeared pools remain in `known_pool_count` and increment `missing_pool_count`
        so historical identity is preserved across disappearance and reappearance.
    """
    dedup = deduplicate_slot_observations([o for o in observations if o.slot == slot])
    by_mint: dict[str, list[TradingPool]] = defaultdict(list)
    for p in pools:
        if p.admission_frame <= slot:
            by_mint[p.base_mint].append(p)

    results: list[MintSlotAggregate] = []
    for base_mint in sorted(by_mint):
        mint_pools = by_mint[base_mint]
        obs_list = [
            (p, dedup[(slot, p.pool)]) for p in mint_pools if (slot, p.pool) in dedup
        ]
        venues = {p.dex.dex_id for p in mint_pools}
        missing_count = len(mint_pools) - len(obs_list)

        known_liqs = [o.liquidity for _, o in obs_list if o.liquidity is not None]
        has_unknown_liq = any(o.liquidity is None for _, o in obs_list)
        total_liq = sum(known_liqs) if known_liqs else None

        known_vols = [o.volume_h1 for _, o in obs_list if o.volume_h1 is not None]
        total_vol = sum(known_vols) if known_vols else None

        known_buys = [o.buys_h1 for _, o in obs_list if o.buys_h1 is not None]
        known_sells = [o.sells_h1 for _, o in obs_list if o.sells_h1 is not None]
        total_buys = sum(known_buys) if known_buys else None
        total_sells = sum(known_sells) if known_sells else None

        primary = None
        if obs_list:
            primary = max(
                obs_list,
                key=lambda item: (
                    item[1].liquidity if item[1].liquidity is not None else -1.0,
                    item[0].pool,
                ),
            )[0].pool

        results.append(
            MintSlotAggregate(
                slot=slot,
                base_mint=base_mint,
                known_pool_count=len(mint_pools),
                observed_pool_count=len(obs_list),
                missing_pool_count=missing_count,
                venue_count=len(venues),
                primary_pool=primary,
                total_liquidity_usd=total_liq,
                has_unknown_reserve_pool=has_unknown_liq,
                total_volume_h1_usd=total_vol,
                total_buys_h1=total_buys,
                total_sells_h1=total_sells,
                partial_coverage=(missing_count > 0 or has_unknown_liq),
            )
        )
    return results


def load_population_from_db(
    db,
    *,
    pools_table: str = "pools",
    observations_table: str = "observations",
) -> tuple[list[TradingPool], list[ObservationRecord], list[CohortMembership]]:
    """Load typed TradingPool, ObservationRecord, and CohortMembership objects.

    ``pools_table``/``observations_table`` let the same loader read either the
    operational working store or the private longitudinal archive, whose table
    names share these columns by design.
    """
    page_by_pool = {}
    for r in db.execute(
        f"""
        SELECT o.pool, min(o.source) AS src
        FROM {observations_table} o
        JOIN {pools_table} p ON p.pool = o.pool AND p.frame = o.slot
        WHERE o.source LIKE 'discovery%'
        GROUP BY o.pool
        """
    ):
        page_by_pool[r["pool"]] = r["src"]

    selected_counts: dict[tuple[int, str], int] = defaultdict(int)
    pool_rows = list(db.execute(f"SELECT * FROM {pools_table} ORDER BY frame, pool"))
    for r in pool_rows:
        if r["selected"]:
            selected_counts[(r["frame"], r["stratum"])] += 1

    pools: list[TradingPool] = []
    cohorts: list[CohortMembership] = []
    for r in pool_rows:
        pools.append(
            TradingPool(
                network_id=NETWORK_SOLANA_MAINNET,
                pool=r["pool"],
                base_mint=r["base"],
                quote_asset=classify_quote_asset(r["quote"]),
                dex=classify_dex(r["dex"]),
                pool_created_at=r["created"],
                first_discovered_at=r["first_seen"],
                first_admitted_at=r["first_seen"] if r["selected"] else None,
                admission_frame=r["frame"],
                admission_page=page_by_pool.get(r["pool"], "discovery"),
            )
        )
        sel_k = selected_counts[(r["frame"], r["stratum"])]
        elig_n = r["eligible_n"] or 0
        inc_prob = min(1.0, sel_k / elig_n) if (elig_n > 0 and sel_k > 0) else 0.0
        cohort_id = f"pilot-{r['frame']}" if r["pilot"] else f"frame-{r['frame']}"
        cohorts.append(
            CohortMembership(
                cohort_id=cohort_id,
                pool=r["pool"],
                base_mint=r["base"],
                frame=r["frame"],
                stratum=r["stratum"],
                selected=bool(r["selected"]),
                eligible_n=elig_n,
                selected_k=sel_k,
                within_frame_inclusion_prob=inc_prob,
                pilot=bool(r["pilot"]),
            )
        )

    observations = [
        ObservationRecord(
            slot=r["slot"],
            pool=r["pool"],
            source=r["source"],
            provider=r["provider"],
            received=r["received"],
            request_id=r["request"],
            schema_version=r["schema_version"],
            liquidity=r["liquidity"],
            price=r["price"],
            volume_h1=r["volume_h1"],
            buys_h1=r["buys_h1"],
            sells_h1=r["sells_h1"],
        )
        for r in db.execute(
            f"SELECT * FROM {observations_table} ORDER BY slot, pool, source"
        )
    ]
    return pools, observations, cohorts
