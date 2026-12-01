# Model Registry — Dead Reckoning Proof of Signal

Every forecasting participant in Dead Reckoning must be versioned, immutable once committed, and registered here with its tier, training provenance, prompt/feature schema versions, inference configuration, and licensing boundaries.

## Shared Protocol Versions

| Contract | Version | Source |
| --- | --- | --- |
| Evidence packet schema | `evidence/v1.0` | `observatory/models.py` (`EvidencePacket`) |
| Point-in-time feature schema | `features/v1.0` | `observatory/features.py` (`FEATURE_VERSION`) |
| AI forecaster prompt template | `pos-prompt/v1.0` | `observatory/models.py` (`PROMPT_VERSION`) |
| Canonical commitment envelope | `forecast/1` | `observatory/forecast.py`, `forecast-worker/src/forecast_engine.ts` |
| Probability encoding | Integer millionths `[0, 1_000_000]` or `None` (explicit abstention) | `observatory/models.py` (`validate_probability_ppm`) |

## Registered Forecasters

### Tier 1 — Deterministic Baselines

| Model ID | Revision | Trained? | Description & Notes | Runtime |
| --- | --- | --- | --- | --- |
| `tier1_persistence` | `persistence/v1.0` | No (zero-shot heuristic) | Projects current liquidity drawdown or activity persistence directly onto the target horizon. | Python & `dead-reckoning-forecast` Worker |
| `tier1_unconditional_base_rate` | `unconditional-base-rate/v1.0` | Yes (Laplace-smoothed historical rate) | Unconditional event prevalence per target with Laplace smoothing (`laplace_alpha=1.0`). Primary reference baseline for Brier/log-loss skill scores. | Python (`observatory/models.py`) |
| `tier1_stratified_base_rate` | `stratified-base-rate/v1.0` | Yes (empirical Bayes shrinkage) | Empirical Bayes base rate stratified by `(target, stratum)` shrunk toward the global prior (`prior_strength=5.0`). | Python (`observatory/models.py`) |
| `tier1_liquidity_activity_rules` | `rules/v1.0` | No (predefined heuristic) | Predefined threshold rules combining liquidity/quote-reserve tier, activity counts, and log-horizon scaling. | Python & `dead-reckoning-forecast` Worker |

### Tier 2 — Statistical & Survival Models

| Model ID | Revision | Trained? | Description & Notes | Runtime |
| --- | --- | --- | --- | --- |
| `tier2_logistic_regression` | `logreg-l2/v1.0` | Yes (L2-regularized gradient descent) | Pure-Python standardized L2 logistic regression (`l2=1.0`, `lr=0.15`, `epochs=250`) over 10 point-in-time numeric features (`log1p_liquidity`, `quote_vault_amount`, `liquidity_ratio_1h`, `liquidity_drawdown_6h`, `tx_h1`, `buy_ratio_1h`, `consecutive_zero_tx_slots`, `coverage_ratio_1h`, `age_since_discovery_s`, `recent_swaps`). | Python (`observatory/models.py`) |
| `tier2_ewma_trend` | `ewma-trend/v1.0` | No (parametric momentum rule) | Log-ratio liquidity/reserve trend forecaster mapping recent 1h/6h momentum onto event probability via logistic link (`alpha=0.4`). | Python & `dead-reckoning-forecast` Worker |
| `tier2_survival_hazard` | `km-hazard/v1.0` | Yes (Kaplan–Meier curve) | Age-conditioned survival forecaster computing `1 - P(T > a + H | T > a)` from left-truncated, right-censored `SurvivalSubject` cohorts (`min_risk_n=5`; abstains cleanly if risk set is empty). | Python (`observatory/models.py`) |

### Tier 3 — AI Agent Adapters (Zero-Shot via Provider-Agnostic HTTP JSON)

All Tier 3 adapters deliver the identical frozen `EvidencePacket` JSON inside `pos-prompt/v1.0`, require strict JSON output (`{"probability_ppm": <int|null>, "abstain_reason": <str|null>}`), record latency/token usage/estimated USD cost, enforce daily USD budgets, and convert malformed responses, timeouts, HTTP errors, or missing credentials into explicit abstentions rather than fabricated guesses.

| Provider | Adapter Class | Revision Pattern | Env Variable | Environment Presence (2026-12-01) | Live Production Status |
| --- | --- | --- | --- | --- | --- |
| OpenAI | `OpenAIAgentAdapter` | `openai/<model>/pos-prompt/v1.0` | `OPENAI_API_KEY` | Present in local shell env | **Disabled (`DR_AI_BUDGET_USD_DAY=0`)** pending explicit inference budget & funding confirmation |
| Google Gemini | `GeminiAgentAdapter` | `gemini/<model>/pos-prompt/v1.0` | `GEMINI_API_KEY` | Present in local shell env | **Disabled (`DR_AI_BUDGET_USD_DAY=0`)** pending explicit inference budget & funding confirmation |
| Anthropic | `AnthropicAgentAdapter` | `anthropic/<model>/pos-prompt/v1.0` | `ANTHROPIC_API_KEY` | Present in local shell env | **Disabled (`DR_AI_BUDGET_USD_DAY=0`)** pending explicit inference budget & funding confirmation |
| DeepSeek | `DeepSeekAgentAdapter` | `deepseek/<model>/pos-prompt/v1.0` | `DEEPSEEK_API_KEY` | Not configured | **Disabled** (missing credential -> clean abstention `missing_DEEPSEEK_API_KEY`) |

> **Important distinction:** Interactive coding subscriptions do not automatically grant funded pay-per-token API balances, and credential presence alone does not authorize production spend. All Tier 3 models are verified offline via `httpx.MockTransport` in `tests/test_phase2.py`, and production Cloudflare execution keeps `DR_AI_BUDGET_USD_DAY="0"` until explicitly enabled.

## Governance & Training Boundaries

The forecasting engine enforces two fail-closed licensing invariants directly in code (`observatory/models.py`):

1. **No training on licensed observations without written authorization (`check_training_governance`):**
   - `UnconditionalBaseRateBaseline.fit`, `StratifiedBaseRateBaseline.fit`, `LogisticRegressionModel.fit`, and `SurvivalHazardForecaster.fit` raise `PermissionError` if any training record has `provenance_tier == "licensed_observations"` unless both `training_authorized=True` and a written `grant_reference` are supplied.
   - Training and evaluation on **synthetic fixtures** and **`independently_sourced_evidence`** (direct Solana PumpSwap onchain observations) are permitted without CoinGecko licensing dependency.
2. **No external AI transmission of licensed observations (`check_ai_transfer_governance`):**
   - `BaseAIAgentAdapter.predict` raises `PermissionError` before making any HTTP call if `packet.provenance_tier == "licensed_observations"` unless `external_ai_transfer_authorized=True` and a written `grant_reference` are supplied.
   - Zero-shot Tier 3 evaluation on `independently_sourced_evidence` is structurally separated from CoinGecko data and safe to enable once a funded daily USD cap is explicitly approved.

## Related Documents

- [FORECAST_PROTOCOL.md](FORECAST_PROTOCOL.md)
- [INDEPENDENT_EVIDENCE.md](INDEPENDENT_EVIDENCE.md)
- [ATTESTATION_PROTOCOL.md](ATTESTATION_PROTOCOL.md)
- [DATA_GOVERNANCE.md](DATA_GOVERNANCE.md)
