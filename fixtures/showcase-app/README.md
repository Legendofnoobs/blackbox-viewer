# Blackbox Viewer — Full Feature Showcase (`fixtures/showcase-app`)

This polyglot repository exercises **all 10 phases** of Blackbox Viewer in one place.

## Open It in Blackbox Canvas
Open `/Users/ahmedrashed/Documents/Projects/blackbox-viewer/fixtures/showcase-app` in VS Code (or temporarily point `.vscode/launch.json` to `${workspaceFolder}/fixtures/showcase-app`), then run **`Blackbox: Open Canvas`**.

## Feature Tour

1. **Noise Filtering (Phase 1):** `package.json`, `tsconfig.json`, and `README.md` are hidden by default. Toggle **`Configs & Tests`** in the top bar to reveal them.
2. **Flow / Groups / Auto Layouts:** Switch between **`Flow`** (left→right layers: `01 UI & ENTRY` → `06 DATA & SCHEMA`), **`Groups`** (app folders), and **`Auto`** (dependency islands + unreferenced shelf).
3. **Intent Subheaders (Phase 9):** Every source card shows its extracted top JSDoc / Python docstring / Rust `//!` comment right under the header.
4. **Per-Line Hover & Edge Pills (Phase 6):** Hover any `import` or `fetch` line inside `CheckoutPage.tsx` or `ordersClient.ts` to isolate that exact wire and see its midpoint label.
5. **Forward Request Trace (Phase 4):** Hover **`CheckoutPage.tsx`** → click **`Trace ↗`** (or select **`★ Checkout End-to-End`** from the **`Flows…`** dropdown) to watch animated particles travel across `POST /api/orders` into Express, FastAPI, and Axum.
6. **Reverse Blast Radius (Phase 8):** Hover **`order.schema.ts`** → click **`Impact`** (or select **`★ Order Schema Blast Radius`** from **`Flows…`**) to see every upstream controller, route, API client, and UI page affected.
7. **Circular Dependency & Dead File Detection (Phase 8):**
   - `payments.service.ts` ↔ `audit.service.ts` light up crimson with **`⟳cycle`**.
   - `legacyFormatter.ts` shows **`∅unused`**.
8. **Symbol-Level Explode (Phase 9):** Hover **`pricingEngine.ts`** or **`orders.controller.ts`** → click **`Explode`** to inspect every function and its internal calls.
9. **In-Card Scrolling & Outline Fold (Phase 7):**
   - Hold **`Shift + Wheel`** over **`pricingEngine.ts`** to scroll past line 42.
   - Click **`{ }`** (or global **`Fold`**) to collapse bodies into clean signatures.
10. **Click-to-Line Native VS Code Editor & Minimap (Phase 7):**
    - Click any code line to zoom smoothly into the **real VS Code editor** right at that exact line.
    - Drag any card header to rearrange; click/drag the bottom-right **Minimap** to navigate.
11. **Card Notes (Phase 9):** Notice the **`●NOTE`** badge on `CheckoutPage.tsx` and `payments.service.ts`. Click **`Note`** on any card hover bar to add/edit notes (saved in `.blackbox/workspace.json`).
12. **Live AI Edit Radar & Diagnostics (Phase 6):** Edit any file from a terminal or tab and watch the card text update live with emerald/blue gutter bars and pulsing halos.
13. **Live Runtime Request Overlay (Phase 10):**
    - Click **`Live: Off`** in the top bar (turns green: **`Live: :4319`**).
    - Run `./trigger-live.sh` to watch `POST /api/orders (201)`, `GET /api/orders/42 (200)`, and `POST /api/payments (500)` flash live across the canvas!
