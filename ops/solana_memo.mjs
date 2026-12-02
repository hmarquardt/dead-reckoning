#!/usr/bin/env node
/**
 * Zero-dependency Solana Memo v2 transaction builder, Ed25519 signer, and Devnet submitter.
 * Uses Node.js built-in crypto (Ed25519). Never permits mainnet submission.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const MEMO_PROGRAM_ID = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const ALPHABET_MAP = new Map([...ALPHABET].map((c, i) => [c, i]));

function base58Encode(buf) {
  let num = 0n;
  for (const byte of buf) num = (num << 8n) + BigInt(byte);
  const chars = [];
  while (num > 0n) {
    chars.push(ALPHABET[Number(num % 58n)]);
    num /= 58n;
  }
  for (const byte of buf) {
    if (byte === 0) chars.push("1");
    else break;
  }
  return chars.reverse().join("");
}

function base58Decode(str) {
  let num = 0n;
  for (const c of str) {
    const v = ALPHABET_MAP.get(c);
    if (v === undefined) throw new Error(`Invalid base58 char: ${c}`);
    num = num * 58n + BigInt(v);
  }
  const bytes = [];
  while (num > 0n) {
    bytes.push(Number(num & 0xffn));
    num >>= 8n;
  }
  for (const c of str) {
    if (c === "1") bytes.push(0);
    else break;
  }
  return Buffer.from(bytes.reverse());
}

function encodeShortVec(len) {
  const out = [];
  let val = len;
  while (true) {
    let elem = val & 0x7f;
    val >>= 7;
    if (val === 0) {
      out.push(elem);
      break;
    }
    out.push(elem | 0x80);
  }
  return Buffer.from(out);
}

function loadOrCreateDevnetKeypair(keypairPath) {
  if (fs.existsSync(keypairPath)) {
    const raw = JSON.parse(fs.readFileSync(keypairPath, "utf-8"));
    const privateKey = crypto.createPrivateKey(raw.privateKeyPem);
    const publicKey = crypto.createPublicKey(raw.publicKeyPem);
    const pubDer = publicKey.export({ format: "der", type: "spki" });
    const pubBytes = pubDer.subarray(pubDer.length - 32);
    return { privateKey, publicKey, pubBytes, pubkeyBase58: base58Encode(pubBytes) };
  }
  fs.mkdirSync(path.dirname(keypairPath), { recursive: true, mode: 0o700 });
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const pubDer = publicKey.export({ format: "der", type: "spki" });
  const pubBytes = pubDer.subarray(pubDer.length - 32);
  const pubkeyBase58 = base58Encode(pubBytes);
  fs.writeFileSync(
    keypairPath,
    JSON.stringify(
      {
        network: "devnet-only",
        pubkey: pubkeyBase58,
        publicKeyPem: publicKey.export({ format: "pem", type: "spki" }),
        privateKeyPem: privateKey.export({ format: "pem", type: "pkcs8" }),
      },
      null,
      2,
    ),
    { mode: 0o600 },
  );
  return { privateKey, publicKey, pubBytes, pubkeyBase58 };
}

function buildSignedMemoTransaction(signer, blockhashBase58, memoText) {
  const memoProgramBytes = base58Decode(MEMO_PROGRAM_ID);
  const blockhashBytes = base58Decode(blockhashBase58);
  const memoBytes = Buffer.from(memoText, "utf-8");

  // Legacy Solana Transaction Message:
  // Header: numRequiredSignatures=1, numReadonlySignedAccounts=0, numReadonlyUnsignedAccounts=1
  const header = Buffer.from([1, 0, 1]);
  const accountKeys = Buffer.concat([
    encodeShortVec(2),
    signer.pubBytes, // index 0: fee payer & signer
    memoProgramBytes, // index 1: Memo v2 program (readonly unsigned)
  ]);
  // Instruction: programIdIndex=1, accounts=[0], data=memoBytes
  const instruction = Buffer.concat([
    Buffer.from([1]), // programIdIndex
    encodeShortVec(1),
    Buffer.from([0]), // signer account index
    encodeShortVec(memoBytes.length),
    memoBytes,
  ]);
  const instructions = Buffer.concat([encodeShortVec(1), instruction]);
  const message = Buffer.concat([header, accountKeys, blockhashBytes, instructions]);

  const signature = crypto.sign(null, message, signer.privateKey);
  const verifiedLocal = crypto.verify(null, message, signer.publicKey, signature);
  if (!verifiedLocal) throw new Error("Local Ed25519 self-verification failed");

  const wireTx = Buffer.concat([encodeShortVec(1), signature, message]);
  return {
    signatureBase58: base58Encode(signature),
    txBase64: wireTx.toString("base64"),
    txBytes: wireTx.length,
    signerPubkey: signer.pubkeyBase58,
    verifiedLocal,
  };
}

async function rpcCall(rpcUrl, method, params) {
  const resp = await fetch(rpcUrl, {
    method: "POST",
    redirect: "error",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const json = await resp.json();
  return { httpStatus: resp.status, json };
}

function parseArgs(argv) {
  const cmd = argv[2];
  const opts = {};
  for (let i = 3; i < argv.length; i += 2) {
    opts[argv[i].replace(/^--/, "")] = argv[i + 1];
  }
  return { cmd, opts };
}

async function main() {
  const { cmd, opts } = parseArgs(process.argv);
  const memo = opts.memo;
  const keypairPath = opts.keypair;
  if (!memo || !keypairPath) {
    throw new Error("Usage: solana_memo.mjs <build-offline|submit-devnet> --memo <text> --keypair <path> [--rpc <url>]");
  }
  const signer = loadOrCreateDevnetKeypair(keypairPath);

  if (cmd === "build-offline") {
    // Deterministic dummy 32-byte blockhash for offline signing & wire-format verification
    const dummyBlockhash = base58Encode(crypto.createHash("sha256").update("offline-blockhash").digest());
    const built = buildSignedMemoTransaction(signer, dummyBlockhash, memo);
    console.log(JSON.stringify({ mode: "offline", memo, ...built }));
    return;
  }

  if (cmd === "submit-devnet") {
    const rpcUrl = opts.rpc || "https://api.devnet.solana.com";
    if (rpcUrl.toLowerCase().includes("mainnet")) {
      throw new Error("Mainnet submission is prohibited");
    }
    if (rpcUrl !== "https://api.devnet.solana.com") throw new Error("Unapproved Devnet endpoint");
    const genesis = await rpcCall(rpcUrl, "getGenesisHash", []);
    if (genesis.json?.result !== "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG") throw new Error("Wrong cluster");
    const balRes = await rpcCall(rpcUrl, "getBalance", [signer.pubkeyBase58, { commitment: "confirmed" }]);
    let lamports = balRes.json?.result?.value ?? 0;
    let airdropStatus = "skipped_funded";
    if (lamports < 10_000) {
      const air = await rpcCall(rpcUrl, "requestAirdrop", [signer.pubkeyBase58, 100_000_000]);
      if (air.json?.error) {
        airdropStatus = `faucet_error:${air.json.error.message || air.json.error.code}`;
      } else {
        airdropStatus = `requested:${air.json.result}`;
        // Wait up to 20s for airdrop confirmation
        for (let i = 0; i < 10; i++) {
          await new Promise((r) => setTimeout(r, 2000));
          const b2 = await rpcCall(rpcUrl, "getBalance", [signer.pubkeyBase58, { commitment: "confirmed" }]);
          lamports = b2.json?.result?.value ?? 0;
          if (lamports >= 10_000) break;
        }
      }
    }

    const bhRes = await rpcCall(rpcUrl, "getLatestBlockhash", [{ commitment: "finalized" }]);
    const blockhash = bhRes.json?.result?.value?.blockhash;
    if (!blockhash) {
      console.log(JSON.stringify({ submitted: false, reason: "missing_blockhash", airdropStatus, lamports }));
      return;
    }
    const built = buildSignedMemoTransaction(signer, blockhash, memo);
    if (lamports < 5_000) {
      console.log(
        JSON.stringify({
          submitted: false,
          reason: "devnet_faucet_unavailable",
          airdropStatus,
          lamports,
          ...built,
        }),
      );
      return;
    }

    const sendRes = await rpcCall(rpcUrl, "sendTransaction", [
      built.txBase64,
      { encoding: "base64", preflightCommitment: "confirmed" },
    ]);
    if (sendRes.json?.error) {
      console.log(
        JSON.stringify({
          submitted: false,
          reason: sendRes.json.error.message || "send_error",
          airdropStatus,
          lamports,
          ...built,
        }),
      );
      return;
    }

    const sig = sendRes.json.result;
    let finalizedTx = null;
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      const txRes = await rpcCall(rpcUrl, "getTransaction", [
        sig,
        { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "finalized" },
      ]);
      if (txRes.json?.result) {
        finalizedTx = txRes.json.result;
        break;
      }
    }

    console.log(
      JSON.stringify({
        submitted: true,
        cluster: "devnet",
        signature: sig,
        airdropStatus,
        lamports,
        finalized: Boolean(finalizedTx),
        finalizedSlot: finalizedTx?.slot ?? null,
        blockTime: finalizedTx?.blockTime ?? null,
        memo,
        signerPubkey: signer.pubkeyBase58,
      }),
    );
    return;
  }

  throw new Error(`Unknown command: ${cmd}`);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
