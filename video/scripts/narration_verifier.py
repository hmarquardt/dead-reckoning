#!/usr/bin/env python3
"""Closed-loop narration verification engine for Dead Reckoning video production.

Provides independent speech-to-text verification (OpenAI whisper-1) against the
canonical screenplay. Never trusts the synthesis model's self-reported transcript.

Enforces:
- Zero omissions, zero insertions, zero substitutions after harmless numeric,
  date-format, URL-punctuation, and domain-compound normalization.
- Explicit rejection of unauthorized conversational commentary / preambles.
- Explicit validation of technical terminology counts.
- Explicit validation of ordered numerical findings and percentages.
- Explicit validation of both sentences of the closing tagline whenever present.
- Explicit detection of consequential pronunciation / morphological errors
  (e.g., 'token' -> 'taken', 'recoveries' -> 'recovery', 'reserve' -> 'reserved').
"""

from __future__ import annotations

import difflib
import hashlib
import os
import re
from pathlib import Path

WHISPER_PROMPT_GLOSSARY = (
    "Dead Reckoning, Elastic Banana, CoinGecko, GeckoTerminal, Solana, "
    "Pump.fun, PumpSwap, Meteora, Raydium, Mainnet, Devnet, Merkle, "
    "SPL Memo, Proof of Signal, Daily Reckoning, Receipt Book, climatology, "
    "quote-reserve, GitHub, deadreckoning.elasticbanana.com."
)

TAGLINE_SENTENCES = (
    "Every token has a life expectancy.",
    "Every prediction has a receipt.",
)

MONTHS = {
    "january",
    "february",
    "march",
    "april",
    "may",
    "june",
    "july",
    "august",
    "september",
    "october",
    "november",
    "december",
}

MONTH_ABBREV = {
    "jan": "january",
    "feb": "february",
    "mar": "march",
    "apr": "april",
    "jun": "june",
    "jul": "july",
    "aug": "august",
    "sep": "september",
    "sept": "september",
    "oct": "october",
    "nov": "november",
    "dec": "december",
}

ONES_WORDS = {
    "zero": 0,
    "oh": 0,
    "one": 1,
    "two": 2,
    "three": 3,
    "four": 4,
    "five": 5,
    "six": 6,
    "seven": 7,
    "eight": 8,
    "nine": 9,
    "ten": 10,
    "eleven": 11,
    "twelve": 12,
    "thirteen": 13,
    "fourteen": 14,
    "fifteen": 15,
    "sixteen": 16,
    "seventeen": 17,
    "eighteen": 18,
    "nineteen": 19,
}

TENS_WORDS = {
    "twenty": 20,
    "thirty": 30,
    "forty": 40,
    "fifty": 50,
    "sixty": 60,
    "seventy": 70,
    "eighty": 80,
    "ninety": 90,
}

ORDINAL_WORDS = {
    "first": 1,
    "second": 2,
    "third": 3,
    "fourth": 4,
    "fifth": 5,
    "sixth": 6,
    "seventh": 7,
    "eighth": 8,
    "ninth": 9,
    "tenth": 10,
    "eleventh": 11,
    "twelfth": 12,
    "thirteenth": 13,
    "fourteenth": 14,
    "fifteenth": 15,
    "sixteenth": 16,
    "seventeenth": 17,
    "eighteenth": 18,
    "nineteenth": 19,
    "twentieth": 20,
    "thirtieth": 30,
}

# Canonical technical terms (already in normalized token form) to validate whenever
# present in the canonical scene narration.
TECHNICAL_TERMS = (
    "coingecko",
    "geckoterminal",
    "solana",
    "pumpfun",
    "pumpswap",
    "meteora",
    "raydium",
    "mainnet",
    "devnet",
    "merkle",
    "spl memo",
    "climatology",
    "dead reckoning",
    "elastic banana",
    "proof of signal",
    "daily reckoning",
    "receipt book",
    "quote reserve",
    "github",
    "api",
    "deadreckoning dot elasticbanana dot com",
)

# Consequential pronunciation or morphological slips that are never harmless.
CONSEQUENTIAL_SLIPS = {
    ("token", "taken"),
    ("tokens", "takens"),
    ("recoveries", "recovery"),
    ("recovery", "recoveries"),
    ("reserve", "reserved"),
    ("fades", "faints"),
    ("merkle", "miracle"),
    ("merkle", "merkel"),
    ("devnet", "defnet"),
    ("mainnet", "magnet"),
    ("solana", "salana"),
    ("pumpswap", "pump shop"),
    ("climatology", "climate ology"),
}

CONVERSATIONAL_PREAMBLE_MARKERS = (
    "all right",
    "alright",
    "sure",
    "okay",
    "ok",
    "here is",
    "let me read",
    "of course",
    "certainly",
    "i will read",
    "reading now",
)


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _ordinal_suffix(n: int) -> str:
    if 11 <= (n % 100) <= 13:
        return f"{n}th"
    return f"{n}{ {1: 'st', 2: 'nd', 3: 'rd'}.get(n % 10, 'th') }"


def _collapse_number_words(tokens: list[str]) -> list[str]:
    """Convert spoken English cardinals and ordinals into canonical digit forms.

    Examples:
      ['two', 'thousand'] -> ['2000']
      ['three', 'hundred', 'twenty'] -> ['320']
      ['twenty', 'four'] -> ['24']
      ['sixty', 'three'] -> ['63']
      ['twenty', 'first'] -> ['21st']
      ['eighth'] -> ['8th']
    """
    out: list[str] = []
    i = 0
    n = len(tokens)

    while i < n:
        tok = tokens[i]

        # Already a numeric ordinal like '8th', '24th', '1st'
        if re.fullmatch(r"\d+(?:st|nd|rd|th)", tok):
            out.append(tok)
            i += 1
            continue

        # Standalone single-word ordinal (first..twentieth, thirtieth)
        if tok in ORDINAL_WORDS:
            out.append(_ordinal_suffix(ORDINAL_WORDS[tok]))
            i += 1
            continue

        # Start of a cardinal (or compound ordinal like 'twenty first')
        if tok in ONES_WORDS or tok in TENS_WORDS:
            # Special case: 'oh' is only zero inside numeric contexts; don't convert conversational 'oh'
            if tok == "oh":
                out.append(tok)
                i += 1
                continue

            total = 0
            current = 0
            j = i
            is_ordinal = False
            consumed = False

            while j < n:
                w = tokens[j]
                if w in ONES_WORDS and w != "oh":
                    # Avoid merging two independent numbers like 'one six' in 'one, six, twenty-four'
                    if current > 0 and current < 20:
                        break
                    if current > 0 and current % 10 != 0:
                        break
                    current += ONES_WORDS[w]
                    consumed = True
                    j += 1
                elif w in TENS_WORDS:
                    # Avoid merging 'twenty thirty' or 'six twenty'
                    if current > 0 and current % 100 != 0:
                        break
                    current += TENS_WORDS[w]
                    consumed = True
                    j += 1
                elif w in ORDINAL_WORDS:
                    # Compound ordinal like 'twenty first' or 'thirty first'
                    if current in (20, 30) and ORDINAL_WORDS[w] < 10:
                        current += ORDINAL_WORDS[w]
                        is_ordinal = True
                        consumed = True
                        j += 1
                    break
                elif w == "hundred":
                    if current == 0:
                        current = 100
                    else:
                        current *= 100
                    consumed = True
                    j += 1
                elif w == "thousand":
                    if current == 0:
                        current = 1000
                    else:
                        current *= 1000
                    total += current
                    current = 0
                    consumed = True
                    j += 1
                else:
                    break

            if consumed:
                val = total + current
                out.append(_ordinal_suffix(val) if is_ordinal else str(val))
                i = j
                continue

        out.append(tok)
        i += 1

    # Normalize month + ordinal day (e.g. 'december 8th' -> 'december 8') because
    # Whisper interchangeably writes 'December 8' and 'December 8th' for 'December eighth'.
    final: list[str] = []
    for tok in out:
        if final and final[-1] in MONTHS:
            m = re.fullmatch(r"(\d{1,2})(?:st|nd|rd|th)", tok)
            if m:
                final.append(m.group(1))
                continue
        final.append(tok)
    return final


def normalize_for_alignment(text: str) -> list[str]:
    """Normalize text for strict verbatim alignment allowing ONLY harmless
    numeric formatting, date formatting, URL punctuation, and domain compounds."""
    s = text.lower()

    # Standardize curly quotes/apostrophes and dashes
    s = s.replace("\u2019", "'").replace("\u2018", "'")
    s = s.replace("\u2014", " ").replace("\u2013", " ")

    # Normalize URL spoken/written forms BEFORE stripping dots
    s = re.sub(
        r"\bdead\s*reckoning\s*(?:\.|dot)\s*elastic\s*banana\s*(?:\.|dot)\s*com\b",
        "deadreckoning dot elasticbanana dot com",
        s,
    )
    # Normalize Pump.fun written/spoken forms BEFORE stripping dots
    s = re.sub(r"\bpump\s*(?:\.|dot)\s*fun\b", "pumpfun", s)
    s = re.sub(r"\bpump\s+fun\b", "pumpfun", s)

    # Normalize dotted acronyms
    s = re.sub(r"\bs\.p\.l\.?\b", "spl", s)
    s = re.sub(r"\ba\.p\.i\.?\b", "api", s)
    s = re.sub(r"\ba\.i\.?\b", "ai", s)

    # Remove thousands commas inside digits: 2,000 -> 2000, 30,386 -> 30386
    s = re.sub(r"(?<=\d),(?=\d{3}\b)", "", s)

    # Expand % sign to ' percent' and $N to 'N dollars'
    s = re.sub(r"(\d)\s*%", r"\1 percent", s)
    s = re.sub(r"\$(\d+(?:\.\d+)?)\b", r"\1 dollars", s)

    # Normalize harmless domain compounds and hyphenations
    replacements = (
        ("coin gecko", "coingecko"),
        ("gecko terminal", "geckoterminal"),
        ("pump swap", "pumpswap"),
        ("dev net", "devnet"),
        ("main net", "mainnet"),
        ("git hub", "github"),
        ("open-source", "open source"),
        ("quote-reserve", "quote reserve"),
        ("small-sample", "small sample"),
        ("zero-liquidity", "zero liquidity"),
        ("fifty-percent", "fifty percent"),
        ("twenty-four-hour", "twenty four hour"),
        ("seventy-two-hour", "seventy two hour"),
        ("24-hour", "24 hour"),
        ("72-hour", "72 hour"),
        ("50-percent", "50 percent"),
    )
    for src, dst in replacements:
        s = s.replace(src, dst)

    # Replace remaining hyphens with spaces so compound numbers like 'sixty-three' split cleanly
    s = s.replace("-", " ")

    # Strip non-alphanumeric punctuation (keep apostrophes inside contractions if any)
    s = re.sub(r"[^a-z0-9'\s]", " ", s)
    raw_tokens = [w.strip("'") for w in s.split() if w.strip("'")]

    # Expand abbreviated month names if Whisper outputs 'Dec.'
    raw_tokens = [MONTH_ABBREV.get(t, t) for t in raw_tokens]

    # Collapse spoken cardinals/ordinals to canonical digits
    tokens = _collapse_number_words(raw_tokens)

    # Re-join 's p l' if spelled out with spaces
    merged: list[str] = []
    i = 0
    while i < len(tokens):
        if i + 2 < len(tokens) and tokens[i : i + 3] == ["s", "p", "l"]:
            merged.append("spl")
            i += 3
        elif i + 2 < len(tokens) and tokens[i : i + 3] == ["a", "p", "i"]:
            merged.append("api")
            i += 3
        elif i + 1 < len(tokens) and tokens[i : i + 2] == ["a", "i"]:
            merged.append("ai")
            i += 2
        else:
            merged.append(tokens[i])
            i += 1
    return merged


def _count_phrase(tokens: list[str], phrase: str) -> int:
    p_toks = phrase.split()
    plen = len(p_toks)
    if plen == 0 or plen > len(tokens):
        return 0
    count = 0
    for idx in range(len(tokens) - plen + 1):
        if tokens[idx : idx + plen] == p_toks:
            count += 1
    return count


def extract_numerical_findings(tokens: list[str]) -> list[str]:
    """Extract ordered canonical numeric findings (including % suffix when followed by 'percent')."""
    findings: list[str] = []
    i = 0
    while i < len(tokens):
        tok = tokens[i]
        if re.fullmatch(r"\d+(?:st|nd|rd|th)?", tok):
            if i + 1 < len(tokens) and tokens[i + 1] == "percent":
                findings.append(f"{tok}%")
                i += 2
                continue
            findings.append(tok)
        i += 1
    return findings


def detect_unauthorized_commentary(
    ref_tokens: list[str], hyp_tokens: list[str], insertions: list[str]
) -> list[str]:
    """Detect conversational preambles, postambles, or unauthorized commentary."""
    hits: list[str] = []
    joined_ins = " | ".join(insertions)
    if insertions:
        for ins in insertions:
            for marker in CONVERSATIONAL_PREAMBLE_MARKERS:
                if marker in ins:
                    hits.append(f"conversational commentary detected: '{ins}'")
                    break
        # Even if not in marker list, leading/trailing insertions before first/after last ref words are commentary
        if hyp_tokens and ref_tokens:
            if hyp_tokens[0] != ref_tokens[0] and len(hyp_tokens) > len(ref_tokens):
                hits.append(
                    f"unauthorized leading insertion before '{ref_tokens[0]}': {joined_ins}"
                )
            if hyp_tokens[-1] != ref_tokens[-1] and len(hyp_tokens) > len(ref_tokens):
                hits.append(
                    f"unauthorized trailing insertion after '{ref_tokens[-1]}': {joined_ins}"
                )
    return sorted(set(hits))


def verify_transcript(
    canonical_text: str,
    whisper_transcript: str,
    *,
    model_transcript: str | None = None,
    duration_s: float | None = None,
) -> dict:
    """Strictly verify independent STT transcript against canonical screenplay.

    Returns a structured verification record with `passed: bool` and detailed
    diagnostics across verbatim diff, technical terms, numerical findings,
    closing tagline sentences, unauthorized commentary, and pronunciation slips.
    """
    ref_tokens = normalize_for_alignment(canonical_text)
    hyp_tokens = normalize_for_alignment(whisper_transcript)

    sm = difflib.SequenceMatcher(None, ref_tokens, hyp_tokens)
    substitutions: list[str] = []
    omissions: list[str] = []
    insertions: list[str] = []
    consequential_errors: list[str] = []

    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag == "replace":
            src = " ".join(ref_tokens[i1:i2])
            dst = " ".join(hyp_tokens[j1:j2])
            substitutions.append(f"{src} -> {dst}")
            if (src, dst) in CONSEQUENTIAL_SLIPS:
                consequential_errors.append(
                    f"consequential pronunciation/morphology slip: '{src}' -> '{dst}'"
                )
            # Also check word-by-word pairs inside multi-word spans
            for rw, hw in zip(ref_tokens[i1:i2], hyp_tokens[j1:j2]):
                if (rw, hw) in CONSEQUENTIAL_SLIPS:
                    consequential_errors.append(
                        f"consequential pronunciation/morphology slip: '{rw}' -> '{hw}'"
                    )
        elif tag == "delete":
            omissions.append(" ".join(ref_tokens[i1:i2]))
        elif tag == "insert":
            insertions.append(" ".join(hyp_tokens[j1:j2]))

    edit_words = sum(
        max(i2 - i1, j2 - j1)
        for tag, i1, i2, j1, j2 in sm.get_opcodes()
        if tag != "equal"
    )
    wer = round(edit_words / max(1, len(ref_tokens)), 4)

    # 1. Technical terminology validation
    tech_expected: dict[str, int] = {}
    tech_missing: list[str] = []
    for term in TECHNICAL_TERMS:
        exp_count = _count_phrase(ref_tokens, term)
        if exp_count > 0:
            tech_expected[term] = exp_count
            got_count = _count_phrase(hyp_tokens, term)
            if got_count != exp_count:
                tech_missing.append(f"{term} (expected {exp_count}, heard {got_count})")
    technical_terms_passed = len(tech_missing) == 0

    # 2. Numerical findings validation
    expected_numbers = extract_numerical_findings(ref_tokens)
    observed_numbers = extract_numerical_findings(hyp_tokens)
    numerical_findings_passed = expected_numbers == observed_numbers

    # 3. Closing tagline validation (whenever tagline sentences appear in canonical text)
    tagline_checks: list[dict] = []
    tagline_required = False
    for sent in TAGLINE_SENTENCES:
        sent_tokens = normalize_for_alignment(sent)
        sent_phrase = " ".join(sent_tokens)
        expected_present = _count_phrase(ref_tokens, sent_phrase) > 0
        if expected_present:
            tagline_required = True
            heard_present = _count_phrase(hyp_tokens, sent_phrase) > 0
            tagline_checks.append(
                {
                    "sentence": sent,
                    "required": True,
                    "passed": heard_present,
                }
            )
    closing_tagline_passed = all(c["passed"] for c in tagline_checks)

    # 4. Unauthorized commentary detection
    commentary_hits = detect_unauthorized_commentary(ref_tokens, hyp_tokens, insertions)

    # 5. Acoustic pacing sanity check
    wpm: float | None = None
    pacing_warnings: list[str] = []
    if duration_s is not None and duration_s > 0:
        wpm = round((len(canonical_text.split()) / duration_s) * 60.0, 1)
        if wpm < 85.0 or wpm > 215.0:
            pacing_warnings.append(
                f"abnormal speaking rate: {wpm} WPM (duration={duration_s:.2f}s)"
            )

    # 6. Check if synthesis model's self-reported transcript diverged from actual audio
    model_transcript_diverged = False
    if model_transcript:
        model_norm = normalize_for_alignment(model_transcript)
        if model_norm != hyp_tokens:
            model_transcript_diverged = True

    # Fail-closed rejection criteria:
    # Reject ANY omission, insertion, substitution, unauthorized commentary,
    # technical term mismatch, numerical finding mismatch, tagline failure, or pacing anomaly.
    failure_reasons: list[str] = []
    if omissions:
        failure_reasons.append(f"omissions: {omissions}")
    if insertions:
        failure_reasons.append(f"insertions: {insertions}")
    if substitutions:
        failure_reasons.append(f"substitutions: {substitutions}")
    if commentary_hits:
        failure_reasons.extend(commentary_hits)
    if consequential_errors:
        failure_reasons.extend(sorted(set(consequential_errors)))
    if not technical_terms_passed:
        failure_reasons.append(f"technical_terms_mismatch: {tech_missing}")
    if not numerical_findings_passed:
        failure_reasons.append(
            f"numerical_findings_mismatch: expected={expected_numbers} observed={observed_numbers}"
        )
    if not closing_tagline_passed:
        failed_taglines = [c["sentence"] for c in tagline_checks if not c["passed"]]
        failure_reasons.append(f"closing_tagline_failed: {failed_taglines}")
    if pacing_warnings:
        failure_reasons.extend(pacing_warnings)

    passed = len(failure_reasons) == 0

    return {
        "passed": passed,
        "ref_word_count": len(ref_tokens),
        "hyp_word_count": len(hyp_tokens),
        "wer": wer,
        "exact_match_ratio": round(sm.ratio(), 4),
        "omissions": omissions,
        "insertions": insertions,
        "substitutions": substitutions,
        "consequential_errors": sorted(set(consequential_errors)),
        "unauthorized_commentary": commentary_hits,
        "technical_terms": {
            "expected": tech_expected,
            "mismatches": tech_missing,
            "passed": technical_terms_passed,
        },
        "numerical_findings": {
            "expected": expected_numbers,
            "observed": observed_numbers,
            "passed": numerical_findings_passed,
        },
        "closing_tagline": {
            "required_in_scene": tagline_required,
            "checks": tagline_checks,
            "passed": closing_tagline_passed,
        },
        "wpm": wpm,
        "pacing_warnings": pacing_warnings,
        "model_transcript_diverged_from_audio": model_transcript_diverged,
        "whisper_transcript": whisper_transcript,
        "model_transcript": model_transcript,
        "failure_reasons": failure_reasons,
    }


def transcribe_audio_independent(
    wav_path: Path,
    *,
    stt_model: str = "whisper-1",
) -> tuple[str, float]:
    """Transcribe rendered WAV independently via OpenAI Whisper API.

    Returns (transcript_text, estimated_cost_usd).
    Never relies on synthesis model self-reported transcripts.
    """
    from openai import OpenAI

    if not os.environ.get("OPENAI_API_KEY"):
        raise RuntimeError(
            "OPENAI_API_KEY is required for independent STT verification."
        )

    # Measure WAV duration for cost estimation (~$0.006/min for whisper-1)
    import subprocess

    dur_str = subprocess.check_output(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            str(wav_path),
        ],
        text=True,
    ).strip()
    dur_s = round(float(dur_str), 3)

    client = OpenAI()
    with wav_path.open("rb") as f:
        resp = client.audio.transcriptions.create(
            model=stt_model,
            file=f,
            language="en",
            temperature=0.0,
            prompt=WHISPER_PROMPT_GLOSSARY,
        )
    text = (resp.text or "").strip()
    est_cost = round((dur_s / 60.0) * 0.006, 6)
    return text, est_cost
