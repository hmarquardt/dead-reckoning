# Vendored binaries (card rasteriser)

The in-Worker social-card renderer needs two kinds of binary that cannot be fetched at
runtime or produced at deploy time: a rasteriser and font data.

| File | Source | Licence | Bytes | SHA-256 |
|---|---|---|---|---|
| `resvg.wasm` | resvg 2.6.2, `@resvg/resvg-wasm` → `index_bg.wasm` | MPL-2.0 | 2478606 | `22bf6e9f9a100d972da0411a69c5ba504367fc1fa87b3b64e3f35e53926d2d70` |
| `fonts/Inter-Regular.subset.ttf` | Inter (Google Fonts), subset | OFL-1.1 (see `fonts/OFL.txt`) | 31476 | `746fe9880f1f91b709a7c7382dd751ac718fec9402aaffcf4a3664e093e2018a` |
| `fonts/Inter-Bold.subset.ttf` | Inter (Google Fonts), subset | OFL-1.1 | 31608 | `fc2a9482e2440ae80c8b95f800f36efab06d9587d0cdceebf7fced25b84d48c9` |
| `fonts/Inter-ExtraBold.subset.ttf` | Inter (Google Fonts), subset | OFL-1.1 | 31724 | `0fc36654c5525e901ae447a685bc4c854e8960267da82567e3251db448d2f813` |

Subsets were produced with

```
pyftsubset Inter_<Weight>.ttf \
  --unicodes="U+0020-007E,U+00A0-00FF,U+2013-2014,U+2018-201D,U+2026,U+00B7,U+00D7,U+2192,U+25CF" \
  --layout-features="kern,liga"
```

which keeps the Worker bundle small. Regenerate only when a card needs glyphs outside that
set (the renderer falls back to a missing-glyph box otherwise).

`ops/scan.py` exempts these paths from the binary-blob rule **only** when the wasm/TTF
magic bytes are present and the file is under 3 MiB. If you replace a file, update this
table: the hash is the record of what was reviewed.
| `resvg.wasm` |  echo 'resvg 2.6.2 (npm @resvg/resvg-wasm, index_bg.wasm)';; *) echo 'Inter (Google Fonts), subset to Latin-1 + punctuation';; esac) |  echo 'MPL-2.0';; *) echo 'OFL-1.1 (see OFL.txt)';; esac) | 2478606 | `22bf6e9f9a100d972da0411a69c5ba504367fc1fa87b3b64e3f35e53926d2d70` |
| `fonts/Inter-Regular.subset.ttf` |  echo 'resvg 2.6.2 (npm @resvg/resvg-wasm, index_bg.wasm)';; *) echo 'Inter (Google Fonts), subset to Latin-1 + punctuation';; esac) |  echo 'MPL-2.0';; *) echo 'OFL-1.1 (see OFL.txt)';; esac) | 31476 | `746fe9880f1f91b709a7c7382dd751ac718fec9402aaffcf4a3664e093e2018a` |
| `fonts/Inter-Bold.subset.ttf` |  echo 'resvg 2.6.2 (npm @resvg/resvg-wasm, index_bg.wasm)';; *) echo 'Inter (Google Fonts), subset to Latin-1 + punctuation';; esac) |  echo 'MPL-2.0';; *) echo 'OFL-1.1 (see OFL.txt)';; esac) | 31608 | `fc2a9482e2440ae80c8b95f800f36efab06d9587d0cdceebf7fced25b84d48c9` |
| `fonts/Inter-ExtraBold.subset.ttf` |  echo 'resvg 2.6.2 (npm @resvg/resvg-wasm, index_bg.wasm)';; *) echo 'Inter (Google Fonts), subset to Latin-1 + punctuation';; esac) |  echo 'MPL-2.0';; *) echo 'OFL-1.1 (see OFL.txt)';; esac) | 31724 | `0fc36654c5525e901ae447a685bc4c854e8960267da82567e3251db448d2f813` |

Subsets were produced with `pyftsubset --unicodes="U+0020-007E,U+00A0-00FF,U+2013-2014,U+2018-201D,U+2026,U+00B7,U+00D7,U+2192,U+25CF"`
so the bundle stays small; regenerate them only when the card needs new glyphs.

`ops/scan.py` exempts these paths from the binary-blob rule **only** when the wasm/TTF
magic bytes are present and the file is under 3 MiB. If you replace any file, update this
table: the hash is the record of what was reviewed.
