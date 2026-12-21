# 在 Workers 上用 Wasm 值得嗎？

以目前的 Akashi 原型來看，**只追求 HTTP 效能或記憶體時，建議使用 Hono JS**。若重點是沿用 Rattle 函式及其來源合約，可保留獨立編譯器，把驗證範圍集中在一次處理完整輸入的函式。現有 Worker 的大部分程式碼仍由 rustc 產生，結果不能用來預測完整 MIR 後端的效能。

## 本機 HTTP

三輪各自啟動全新的 workerd，輪替三個實作的執行順序。下表各欄取三輪中位數。每輪每個路徑先暖機 2,000 次，再用 12 個並行客戶端送 20,000 次請求。每次讀完並檢查狀態碼及 body。表內的 Rust 指 Akashi 相容版，混合版是此 repo 的 Worker。

| 請求 | Hono JS req/s | Rust 單模組 req/s | 混合版 req/s | 混合版比 Hono | p95 µs，Hono / Rust / 混合 |
| --- | ---: | ---: | ---: | ---: | ---: |
| GET /health | 55,362 | 51,080 | 46,903 | −15.3% | 297 / 330 / 361 |
| GET /api/42?tab=info | 54,058 | 48,778 | 47,509 | −12.1% | 277 / 312 / 314 |
| POST /size，1 KiB | 28,871 | 25,336 | 25,183 | −12.8% | 443 / 513 / 512 |
| POST /valid-json，4,097 bytes | 21,043 | 15,711 | 12,564 | −40.3% | 617 / 818 / 1,028 |

| 每次請求的 workerd 主執行緒 CPU，µs | Hono JS | Rust 單模組 | 混合版 |
| --- | ---: | ---: | ---: |
| /health | 16.61 | 18.32 | 19.91 |
| /api/42 | 17.23 | 19.27 | 19.79 |
| /size | 33.06 | 37.81 | 38.25 |
| /valid-json | 45.31 | 61.32 | 77.19 |

- [Hono JS](hono.js) 使用 npm 的 Hono 5.0.3，與兩個 Wasm 版本共用有上限的 body reader。JS 直接處理路由，使用 TextDecoder 和 JSON.parse。Akashi 適配器還會編碼 path、query 與 headers，將輸入複製到 Wasm，再複製回應。兩邊的 URL、header 與 JSON 拒絕規則並不完全相同。以上僅比較相同成功輸入。
- 兩個 Akashi 版本共用相同的轉換、路由、JS 適配器、Rust 編譯參數及 ABI。單模組版把四個函式交給 rustc，混合版從 `grammar.wasm` 匯入相同函式。普通路由不會呼叫這四個函式，兩版在這些案例的差異不能歸因於 MIR。
- JSON 使用 2,048 個一位數字的陣列，刻意放大狀態轉移的成本。混合版的吞吐量比單模組版低 20%。其他 JSON 形狀和應用程式需另測。

## 排除 HTTP 的測試

[Node 測試](dispatch.js) 先把輸入放進 Wasm，反覆呼叫 `dispatch`。包含路由與輸出序列化，排除 HTTP、請求編碼與 JS 複製。兩版的簡單請求各約 0.08 到 0.12 µs。數字陣列的五批平均耗時取中位數後，混合版為 34.04 µs，Rust 單模組為 17.12 µs。這能看出函式分拆和程式碼產生策略的合計影響，無法單獨估出跨模組呼叫的成本。Node 與 workerd 的結果不可直接相減。

下一步值得實驗的是讓同一個 Wasm 模組處理整段輸入，與單模組 Rust 對照。若要評估實際上線收益，應加入代表性資料、流量分布、冷啟動和部署後的 CPU 數據。

## 記憶體

| 本機 workerd 行程，MiB | Hono JS | Rust 單模組 | 混合版 |
| --- | ---: | ---: | ---: |
| 監聽後 RSS | 56.98 | 58.46 | 58.04 |
| 全程峰值 RSS | 173.54 | 169.93 | 168.30 |
| 結束前 private clean + dirty | 170.59 | 166.99 | 165.35 |

以上來自 Linux `/proc`，排除獨立的 Go 用戶端，但包含 workerd、V8、共享頁及記憶體回收時機的影響。峰值相差約 5.2 MiB，僅憑這組數字無法判定單一 isolate 或每次請求能省多少記憶體。主執行緒 CPU 取自 `/proc/PID/schedstat`，不含背景執行緒，不能視為 Cloudflare 計費數據。

另外可直接觀察 Wasm 線性記憶體。將範例堆疊從 1 MiB 調至 128 KiB 後，初始值由 17 頁降至 3 頁（192 KiB）。兩個 Akashi 版本跑完測試案例後為 4 頁，接著處理 64 KiB body 時成長到 6 頁（384 KiB），同一輸入再呼叫 10,000 次仍為 6 頁。這是線性記憶體容量，並非存活的配置量。更深遞迴或新增 handler 前要重測堆疊。純量 `grammar.wasm` 和 `status.wasm` 不需要線性記憶體。

## 重現與原始資料

本機 Linux x86-64，Ryzen AI MAX+ 395，workerd 2026-12-16，Node 26.13.1，rustc 1.99.1，Go 1.27.3。測量本機 HTTP/1.1 keep-alive，無 TLS、外部網路或 Wrangler proxy，未固定 CPU 核心。這是小型可行性測試，沒有正式流量的統計保證。

```sh
npm run bench
# 或以較小的樣本檢查工具
ROUNDS=1 COUNT=1000 CLIENTS=4 npm run bench
```

需要 [Worker 建置環境](../README.md)、Linux procfs 及 Go。可透過 `GO` 指定執行檔。[執行腳本](run.py) 和 [HTTP 用戶端](load.go) 將新結果寫入 `build/http.json`，獨立測試寫入 `build/dispatch.json`。本次報告對應 [HTTP 三輪資料](results/http.json) 與 [dispatch 五批資料](results/dispatch.json)。
