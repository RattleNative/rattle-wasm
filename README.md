# rattle-wasm

把 Rattle 的部分純量函式編成 WebAssembly，並用 Akashi 示範 Cloudflare Workers 整合。

**目前採用獨立 repo。** 這裡維護從 MIR 到 Wasm 的後端、SDK 打包、測試和 Worker 適配器。Rattle 提供前端，Akashi 是選用的整合範例。保留既有 Rattle fork 作為上游依賴，只有需要改變 target、資料布局、常數求值或證明模型時，才在那邊做最小變更。MIR 格式是內部介面，因此 SDK 內的前端、函式庫介面和解碼器必須成套更新。

**效能決策**　若主要目標是提高簡單 API 吞吐量或節省記憶體，建議維持 Hono JS。這次本機四個案例的混合版吞吐量低 12% 至 40%，整個 workerd 的峰值 RSS 中位數低約 3%。若目標是重用 Rattle 程式碼，建議先把一次能處理完整輸入的函式做成 Wasm。詳見 [效能、記憶體與測試限制](bench/README.md)。

## 獨立編譯器

第一次建置需要 x86-64 Linux、Bash、GNU coreutils、Node/npm 和已 [bootstrap 的 Rattle](https://github.com/relationalproof/rattle/blob/5584ef617bb750a2ec46247d2822e75f1314264c/rattle/README.md#building-from-source)。預設讀取 `../rattle/rattle`，也能用 `RATTLE` 指到任意包含 `build/rattle`、`build/stage5` 和 `bootstrap/steps.sh` 的 Rattle 目錄。測試使用 [relationalproof/rattle](https://github.com/relationalproof/rattle) 的 checkout `5584ef6` 和現有編譯器，MIR 版本 `178810e5606b0129`。

```sh
npm ci
npm run sdk
npm run test:core
build/sdk/rattle-wasm examples/status/src/lib.rt status build/status.wasm classify
```

[setup.sh](tools/setup.sh) 在 `build/sdk/` 放入 Rattle 前端、core/std 介面、此 repo 編譯的 `mir2wat` 和 WABT。整個目錄約 111 MiB，只在編譯主機使用。把它複製到另一個相容的 Linux 環境就可執行其中的 `rattle-wasm`，只需 Bash、GNU 工具和 Node。這條路徑不依賴 Akashi、Rust、Bazel、npm 套件目錄或 Rattle 原始碼。要在另一份 checkout 使用已建好的 SDK，設定 `RATTLE_WASM_SDK=/path/to/sdk` 即可。升級上游或切換 `RATTLE` 後請重新執行 `npm run sdk`。SDK 是本機產物，未納入版控。

## Akashi Worker 範例

**可行性結論**　Akashi 的 HTTP 處理可以在本機 Workers runtime 跑起來。這個 spike 實作了小範圍的 Rattle MIR 後端，並用 Rust 相容層補齊完整應用需要的功能。現有 Rattle 編譯器仍無法直接把整個 Akashi 編成 Wasm。

| 產物 | 實際編譯流程 | 負責的工作 |
| --- | --- | --- |
| `build/grammar.wasm` | 原版 `../hono/src/lib.rt` → `rattle mir` → [Rattle 寫的後端](backend/main.rt) → WAT → WABT | Akashi JSON 的 `advance`、`string_step`、`marker`、`space`，共 2,240 bytes，無 imports |
| `build/akashi.wasm` | [由 Akashi 原始碼產生 Rust 相容副本](tools/build.py) → `rustc --target wasm32-unknown-unknown` | App、radix router、handler、查詢與回應處理，58,200 bytes，只匯入上列四個函式 |
| [Worker](worker/index.js) | Wrangler 打包 JS 與兩個 Wasm 模組 | Fetch、大小限制、傳遞位元組、建立 Response |
| `build/status.wasm` | [獨立 .rt 範例](examples/status/src/lib.rt) → MIR → WAT → Wasm | 不需要 rustc 的編譯範例，含私有函式呼叫 |

**驗證邊界**　`rattle mir` 產生的檔案沒有附帶證明。這個後端、Rust 相容轉換與 JS ABI 都未經形式驗證。Rattle 的 [後端定理](https://github.com/relationalproof/rattle/blob/5584ef617bb750a2ec46247d2822e75f1314264c/rattle/compiler/backend/refinement/README.md) 描述的是 x86-64 Linux 模型。即使原始程式的證明通過，也不能宣稱 Worker 具有相同的保證。

### 執行 Worker

預設讀取 `../hono`，可用 `AKASHI` 改指 [Akashi](https://github.com/relationalproof/akashi) 的目錄。`npm run build` 需要 SDK、Python 3、rustc 及 Wasm 標準函式庫。完整的 `npm test` 還需要原始 Rattle 建置樹，以便連結 x86-64 對照程式。

測試使用 Rattle checkout `5584ef6` 的現有編譯器（檔頭版本 `178810e5606b0129`）、Akashi `74d79b0` 的 src 和 hello、Node 26.13.1、rustc 1.99.1、Wrangler 4.176.0。只有 Akashi 相容層需要 Rust Wasm 標準函式庫。建置腳本優先使用 `RUSTC`，其次為 `~/.cargo/bin/rustc` 和 PATH。

```sh
npm ci
~/.cargo/bin/rustup target add wasm32-unknown-unknown
npm test
npm run bundle
npm run dev
```

`npm test` 會重建全部模組、原生 Rattle 對照程式並啟動本機 workerd 測試。只要建置應用可執行 `npm run build`。`npm run bundle` 透過 [Wrangler dry-run](https://developers.cloudflare.com/workers/wrangler/bundling/) 在 `dist/` 產生上傳內容，這次量到 62.69 KiB、gzip 26.00 KiB。未上傳到 Cloudflare。確認帳號和 [Worker 名稱](wrangler.jsonc) 後，`npm run deploy` 才會實際發布。

在另個終端機測試預設開發埠。前三條沿用 [Akashi hello](https://github.com/relationalproof/akashi/blob/74d79b03fa2d20912eece099c9df1e67c092145b/examples/hello/src/main.rt) 的註冊程式碼，後兩條是 [額外測試路由](worker/routes.rt)。

```sh
curl -i http://localhost:8787/health
curl -i 'http://localhost:8787/api/42?tab=info'
curl -i --data-binary '雪😀' http://localhost:8787/size
curl -i -d '{"a":1.2e-1}' http://localhost:8787/valid-json
curl -i -H 'X-Trace: demo' 'http://localhost:8787/info/42?q=A+B%26C'
```

預期依序得到 `ok`、`{"id":"42"}`、`7`、`valid` 和 `{"id":"42","q":"A B&C"}`。最後一條也會回傳 `X-Trace: demo`。用 `[01]` 呼叫 `/valid-json` 會得到 400。

## 單獨把 .rt 編成 Wasm

```sh
tools/rt2wasm.sh examples/status/src/lib.rt status build/status.wasm classify
node --input-type=module <<'JS'
import { readFileSync } from "node:fs";
const mod = new WebAssembly.Module(readFileSync("build/status.wasm"));
const classify = new WebAssembly.Instance(mod).exports["status::classify"];
console.log([200, 404, 503].map(classify)); // [1, 0, 2]
JS
```

[腳本](tools/rt2wasm.sh) 的參數依序為 crate 根檔、crate 名、輸出位置和一個以上的函式路徑。路徑可寫成 `grammar::advance`，匯出名稱會加上 crate 前綴。中間產物為同名的 `.mir` 和 `.wat`。主機工具只接受由相同編譯器產生的可信 MIR。

- 目前支援 `bool/u8/u16/u32`，Wasm ABI 一律用 i32，窄型別取低位元，布林值請傳 0 或 1。支援比較、部分整數及位元運算、轉型、條件、區塊、迴圈與同 crate 無泛型直接呼叫。只編譯匯出函式可達的部分。
- 未支援切片、指標讀寫、`usize`、enum、泛型、間接呼叫、配置與系統呼叫。遇到不支援的 MIR 會回報錯誤。沒有用途的來源位置指標可略過，讀取這類指標會失敗。
- `Strict` 算術假設呼叫符合來源的前置條件及無溢位義務。Wasm 整數運算本身會回繞。請另行檢查原始碼證明，勿把實驗工具當作執行期檢查。
- 獨立範例的合約和 [AnTT tactic](examples/status/proofs/Lib.antt) 可用 Bazel 9.3.1 執行 `../rattle/rattle/build/bazel build //examples/status`，本機已通過。這個原始碼檢查與 Wasm 建置是兩條獨立流程。

## Workers 介面

[Cloudflare 的 Wasm 文件](https://developers.cloudflare.com/workers/runtime-apis/webassembly/) 說明 Workers 使用預編譯模組、沒有多執行緒，WASI 也只有部分支援。Wrangler 把靜態匯入的 `.wasm` 提供成 `WebAssembly.Module`。本例在模組載入時建立兩個 instance，將 grammar 的 exports 傳進 akashi 的 `rattle` imports，無 WASI、socket 或 JS 函式 imports。

[Akashi runtime](https://github.com/relationalproof/akashi/blob/74d79b03fa2d20912eece099c9df1e67c092145b/src/runtime.rt) 的 `serve_workers` 會建立 TCP listener 和執行緒。Worker 直接走 [Service::request_parts](https://github.com/relationalproof/akashi/blob/74d79b03fa2d20912eece099c9df1e67c092145b/src/app.rt)，由 Fetch 處理 HTTP 傳輸。這樣能保留 header、query 和 body，也省去組裝整段 HTTP/1.1 再解碼的成本。路由表在每個應用 instance 第一次請求時建立一次。

1. JS 先非同步讀取有上限的 body，完成後才進入同步的 Wasm 呼叫區段。
2. [ABI](worker/abi.rs) 的 `prepare(len)` 保留輸入緩衝區並回傳位址。JS 寫入 path、原始 query、CRLF 分隔的 Fetch headers 和原始 body。路徑使用 URL.pathname，保留百分比編碼。
3. `dispatch(method, path_len, query_len, fields_len)` 回傳輸出位址。前三個 little-endian u32 是狀態碼、header 長度和 body 長度，其後為 NUL 分隔的 header 名值對及 UTF-8 body。JS 重新取得可能已成長的記憶體並複製回應。若遇 trap，捨棄該應用 instance。
4. 適配器支援 GET、POST、PUT、DELETE、OPTIONS，其餘回 405。path 加 query 上限 8 KiB、header 區塊 32 KiB、body 64 KiB，此範例預留 128 KiB 線性記憶體作為堆疊，線性記憶體上限 16 MiB。這些是實驗設定。Fetch 可能合併重複標頭或正規化 URL。尚未支援串流、非同步 handler、Workers bindings 和依賴原生時間或作業系統的 middleware。

## 測試證據

[測試](test/worker.test.js) 透過 [原生對照程式](test/native.rt) 比對四個函式的全部 131,584 組輸入和八組 HTTP status/body。原生測試在建置目錄調整四個函式的可見性，保留函式內容與合約，用 Rattle baseline 編譯並以 `--unproved` 連結。另測模組匯入、負面案例、UTF-8、JSON surrogate、headers、大小邊界、40 組並行 HTTP 請求。這些測試只涵蓋列出的範圍，未測雲端延遲、CPU 配額或冷啟動。

## 若要移除 Rust 相容層

**建議下一個里程碑是原生 MIR 編譯 `router::lookup`，比對命中的 handler ID 和 capture 位元組。** 先處理靜態路由表和借用切片，可在不引入 heap 的前提下驗證記憶體模型。再擴充到 `Tree` 和完整 `App`。

| 階段 | 目前卡點和做法 | 可驗收的結果 |
| --- | --- | --- |
| 前端與資料布局 | [CLI 原始碼](https://github.com/relationalproof/rattle/blob/5584ef617bb750a2ec46247d2822e75f1314264c/rattle/compiler/cli/src/arguments.rt) 包含兩種 x86-64 target，現有二進位實測不認得 `--target`。[crate target](https://github.com/relationalproof/rattle/blob/5584ef617bb750a2ec46247d2822e75f1314264c/rattle/compiler/resolve/src/collect/options.rt) 只列 X64Linux。[concrete.rt](https://github.com/relationalproof/rattle/blob/5584ef617bb750a2ec46247d2822e75f1314264c/rattle/compiler/backend/abi/layout/src/concrete.rt) 將 usize 合併為 u64，[layout.rt](https://github.com/relationalproof/rattle/blob/5584ef617bb750a2ec46247d2822e75f1314264c/rattle/compiler/backend/abi/layout/src/layout.rt) 的 pointer 為 8 bytes。需把 pointer width、alignment、niche 和常數求值改為依 target 決定 | 驗證 wasm32 的 usize、切片、tuple 與 Option 布局及跨模組傳參 |
| MIR 與路由 | 沿用 [rattle mir](https://github.com/relationalproof/rattle/blob/5584ef617bb750a2ec46247d2822e75f1314264c/rattle/compiler/cli/src/steps.rt) 和獨立後端。參考 [AArch64 原型](https://github.com/relationalproof/rattle/blob/5584ef617bb750a2ec46247d2822e75f1314264c/rattle/compiler/backend/aarch64/baseline/src/lower.rt) 的實例佇列及 trait 解析，加入跨 crate 的 core、泛型實例化、靜態資料、load/store 和 discriminant | 跑 [lookup](https://github.com/relationalproof/akashi/blob/74d79b03fa2d20912eece099c9df1e67c092145b/src/router.rt)，驗證先註冊優先、參數、萬用路徑和切片邊界 |
| 配置與呼叫 | 實作單執行緒 allocator、stack、bulk memory、panic trap、drop，並使用 Wasm table 和 call_indirect 支援 handler。將 SIMD 32 lanes 拆為兩個 v128 或保留純量路徑 | `Vec`、`Box`、`Tree`、`Service` 和 hello 可由 MIR 直接編譯，重複請求後記憶體穩定 |
| 整合與證明 | 在 CLI/Bazel 加正式 target、匯出入口與 Workers 專用 runtime。依 32-bit 假設重查 library 和應用，建立 Wasm 語意及對應的 refinement 證明 | 移除 source 轉換，區分來源合約、Wasm 產物及 host ABI 的可信範圍 |

現階段的相容層只改 `build/compat/` 的副本。它移除指定檔案的 Rattle 合約、ghost 和 Model，保留 JSON 原有的 8-byte 與逐位元組掃描，以 rustc 編譯其他邏輯。對四個需改寫的來源檔設有內容檢查，變更時需先檢視轉換。它適合驗證部署與 ABI，無法當成通用的 Rattle 轉譯器。
