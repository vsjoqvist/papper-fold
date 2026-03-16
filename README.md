# Paper Fold & Cut

Interactive editor for the [fold-and-cut theorem](https://en.wikipedia.org/wiki/Fold-and-cut_theorem) — draw any straight-line shape, compute the crease pattern, fold flat, and make a single straight cut.

## Status

The editor is complete. **The theorem algorithm is the only thing left to implement** — see [`src/lib.rs`](src/lib.rs) → `compute_fold_lines()`.

## Quick start

```bash
# 1. Install wasm-pack (one-time)
curl https://rustwasm.github.io/wasm-pack/installer/init.sh -sSf | sh

# 2. Build the WASM module
wasm-pack build --target web --out-dir web/pkg

# 3. Serve the web directory (any static server works)
cd web && python3 -m http.server 8080
# → open http://localhost:8080
```

## Project layout

```
papper_fold/
├── src/
│   └── lib.rs          ← Rust/WASM: geometry validation + theorem stub
├── web/
│   ├── index.html
│   ├── style.css
│   ├── app.js          ← Editor: all interaction, rendering, UI
│   └── pkg/            ← Built by wasm-pack (gitignored)
├── .github/
│   └── workflows/
│       └── deploy.yml  ← Builds WASM & deploys to GitHub Pages
└── Cargo.toml
```

## Implementing the theorem

Open `src/lib.rs` and fill in `compute_fold_lines()`. The function receives:

- **`points_flat`** — `[x₀, y₀, x₁, y₁, …]` for every polygon concatenated
- **`poly_sizes`** — number of vertices per polygon (first polygon is the outer shape, remaining are holes)

It should return a JSON string:
```json
[
  { "x1": 0.0, "y1": 50.0, "x2": 210.0, "y2": 50.0, "kind": "mountain" },
  { "x1": 30.0, "y1": 0.0, "x2": 30.0, "y2": 297.0, "kind": "valley" }
]
```

### Suggested algorithm: straight skeleton

1. Compute the **straight skeleton** of the input polygon (with holes).
2. Each arc of the skeleton becomes a crease line.
3. Assign **mountain / valley** designations so folded layers align.
4. Optionally translate the crease pattern onto the chosen paper size.

### References

- Demaine, E., Demaine, M., Lubiw, A. — *Folding and Cutting Paper* (1999)
- Demaine, E., O'Rourke, J. — *Geometric Folding Algorithms* ch. 17 (2007)
- [`straight-skeleton` crate](https://crates.io/crates/straight-skeleton) on crates.io

## GitHub Pages deployment

Push to `main` — the workflow in `.github/workflows/deploy.yml` builds the WASM and deploys the `web/` directory automatically.

Enable GitHub Pages in **Settings → Pages → Source: GitHub Actions** before the first push.

## Keyboard shortcuts

| Key | Action |
|-----|--------|
| `D` | Draw tool |
| `V` | Select tool |
| `G` | Toggle grid |
| `⌘Z` / `Ctrl Z` | Undo |
| `⌘⇧Z` / `Ctrl Y` | Redo |
| `Delete` | Delete selected vertex / shape |
| `Esc` | Cancel draw / deselect |
| `0` | Fit paper to view |
| `+` / `-` | Zoom in / out |
| Scroll | Zoom |
| Space + drag | Pan |
| `⌘P` | Print |
