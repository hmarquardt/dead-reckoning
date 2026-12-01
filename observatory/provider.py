"""Provider-independent observation interface and direct Solana RPC adapter evaluation.

Separates market-data provenance cleanly across:
  - CoinGeckoProviderAdapter  -> licensed_observations (6h raw / 24h working cache)
  - SolanaRpcProviderAdapter  -> independently_sourced_evidence (direct finalized chain state)
"""

from dataclasses import dataclass
from typing import Protocol

from .governance import (
    ARTIFACT_INDEPENDENTLY_SOURCED_EVIDENCE,
    ARTIFACT_LICENSED_OBSERVATIONS,
)
from .ingest import parse as parse_coingecko_pool


@dataclass(frozen=True)
class NormalizedPoolObservation:
    """Provider-independent canonical pool observation with explicit provenance tier."""

    provider_id: str
    provenance_tier: str
    slot: int
    received: float
    pool: str
    base_mint: str
    quote_mint: str
    dex: str
    pool_created_at: float | None
    liquidity_usd: float | None
    price_usd: float | None
    volume_h1_usd: float | None
    buys_h1: int | None
    sells_h1: int | None
    # Optional chain-native fields (populated by independent Solana RPC providers)
    finalized_slot: int | None = None
    base_vault_amount: float | None = None
    quote_vault_amount: float | None = None


@dataclass(frozen=True)
class OnchainMintProvenance:
    """Independently verified SPL Token Mint state from finalized Solana JSON-RPC."""

    mint: str
    provider_id: str
    provenance_tier: str
    finalized_slot: int
    mint_initialized_block_time: int | None
    decimals: int | None
    supply_raw: int | None
    mint_authority_active: bool | None
    freeze_authority_active: bool | None


class ObservationProvider(Protocol):
    provider_id: str
    provenance_tier: str

    def normalize_pool_rows(
        self, raw_rows: list[dict], slot: int, received: float
    ) -> list[NormalizedPoolObservation]:
        """Convert provider-specific payloads into canonical NormalizedPoolObservations."""


class CoinGeckoProviderAdapter:
    """Wraps CoinGecko JSON:API pool rows under explicit licensed_observations provenance."""

    provider_id = "coingecko-onchain"
    provenance_tier = ARTIFACT_LICENSED_OBSERVATIONS

    def normalize_pool_rows(
        self, raw_rows: list[dict], slot: int, received: float
    ) -> list[NormalizedPoolObservation]:
        out: list[NormalizedPoolObservation] = []
        for row in raw_rows:
            ident, _, metrics = parse_coingecko_pool(row, received)
            pool, base, quote, dex, created = ident
            liq, price, vol, buys, sells = metrics
            out.append(
                NormalizedPoolObservation(
                    provider_id=self.provider_id,
                    provenance_tier=self.provenance_tier,
                    slot=slot,
                    received=received,
                    pool=pool,
                    base_mint=base,
                    quote_mint=quote,
                    dex=dex,
                    pool_created_at=created,
                    liquidity_usd=liq,
                    price_usd=price,
                    volume_h1_usd=vol,
                    buys_h1=buys,
                    sells_h1=sells,
                )
            )
        return out


class SolanaRpcProviderAdapter:
    """Direct Solana JSON-RPC parser for independently sourced onchain provenance.

    Operates on finalized jsonParsed RPC responses (getAccountInfo / getMultipleAccounts /
    getSignaturesForAddress). Does NOT supply USD pricing without an independent oracle,
    preserving honest separation between chain-native token quantities and indexed USD values.
    """

    provider_id = "solana-rpc-direct"
    provenance_tier = ARTIFACT_INDEPENDENTLY_SOURCED_EVIDENCE

    def parse_mint_account(
        self,
        mint: str,
        rpc_account_result: dict,
        earliest_signature_block_time: int | None = None,
    ) -> OnchainMintProvenance:
        ctx_slot = int(rpc_account_result["context"]["slot"])
        val = rpc_account_result.get("value")
        if not val:
            return OnchainMintProvenance(
                mint=mint,
                provider_id=self.provider_id,
                provenance_tier=self.provenance_tier,
                finalized_slot=ctx_slot,
                mint_initialized_block_time=earliest_signature_block_time,
                decimals=None,
                supply_raw=None,
                mint_authority_active=None,
                freeze_authority_active=None,
            )
        info = val["data"]["parsed"]["info"]
        return OnchainMintProvenance(
            mint=mint,
            provider_id=self.provider_id,
            provenance_tier=self.provenance_tier,
            finalized_slot=ctx_slot,
            mint_initialized_block_time=earliest_signature_block_time,
            decimals=int(info["decimals"]),
            supply_raw=int(info["supply"]),
            mint_authority_active=(info.get("mintAuthority") is not None),
            freeze_authority_active=(info.get("freezeAuthority") is not None),
        )

    def normalize_pool_rows(
        self, raw_rows: list[dict], slot: int, received: float
    ) -> list[NormalizedPoolObservation]:
        """Normalize decoded chain-native pool vault snapshots (native amounts only; USD optional)."""
        out: list[NormalizedPoolObservation] = []
        for row in raw_rows:
            out.append(
                NormalizedPoolObservation(
                    provider_id=self.provider_id,
                    provenance_tier=self.provenance_tier,
                    slot=slot,
                    received=received,
                    pool=row["pool"],
                    base_mint=row["base_mint"],
                    quote_mint=row["quote_mint"],
                    dex=row["dex"],
                    pool_created_at=row.get("pool_created_block_time"),
                    liquidity_usd=row.get("independent_liquidity_usd"),
                    price_usd=row.get("independent_price_usd"),
                    volume_h1_usd=None,
                    buys_h1=None,
                    sells_h1=None,
                    finalized_slot=int(row["finalized_slot"]),
                    base_vault_amount=float(row["base_vault_amount"]),
                    quote_vault_amount=float(row["quote_vault_amount"]),
                )
            )
        return out
