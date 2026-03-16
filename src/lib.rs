use wasm_bindgen::prelude::*;

// ─── Geometry primitives ──────────────────────────────────────────────────────

fn cross2d(ox: f64, oy: f64, ax: f64, ay: f64, bx: f64, by: f64) -> f64 {
    (ax - ox) * (by - oy) - (ay - oy) * (bx - ox)
}

fn dist2(ax: f64, ay: f64, bx: f64, by: f64) -> f64 {
    let dx = ax - bx;
    let dy = ay - by;
    dx * dx + dy * dy
}

/// Check whether two line segments properly cross (touching at shared endpoints
/// does **not** count as a crossing, since adjacent polygon edges share vertices).
#[wasm_bindgen]
pub fn segments_cross(
    a1x: f64, a1y: f64, a2x: f64, a2y: f64,
    b1x: f64, b1y: f64, b2x: f64, b2y: f64,
) -> bool {
    const EPS: f64 = 1e-10;

    // Shared endpoint → not a crossing
    if dist2(a1x, a1y, b1x, b1y) < EPS
        || dist2(a1x, a1y, b2x, b2y) < EPS
        || dist2(a2x, a2y, b1x, b1y) < EPS
        || dist2(a2x, a2y, b2x, b2y) < EPS
    {
        return false;
    }

    let d1 = cross2d(b1x, b1y, b2x, b2y, a1x, a1y);
    let d2 = cross2d(b1x, b1y, b2x, b2y, a2x, a2y);
    let d3 = cross2d(a1x, a1y, a2x, a2y, b1x, b1y);
    let d4 = cross2d(a1x, a1y, a2x, a2y, b2x, b2y);

    ((d1 > 0.0 && d2 < 0.0) || (d1 < 0.0 && d2 > 0.0))
        && ((d3 > 0.0 && d4 < 0.0) || (d3 < 0.0 && d4 > 0.0))
}

/// Validate that no two edges across all given polygons improperly cross.
///
/// # Input format
/// - `points_flat`: x₀, y₀, x₁, y₁, … for every polygon concatenated
/// - `poly_sizes`: number of vertices for each polygon
///
/// # Returns
/// JSON: `{ "valid": bool, "crossings": [[pi, ei, pj, ej], …] }`
///       where each entry names the polygon index and edge index of the two
///       crossing edges.
#[wasm_bindgen]
pub fn validate_polygons(points_flat: &[f64], poly_sizes: &[u32]) -> String {
    struct Edge {
        poly: usize,
        edge: usize,
        a: (f64, f64),
        b: (f64, f64),
    }

    let mut edges: Vec<Edge> = Vec::new();
    let mut offset = 0usize;

    for (poly_idx, &size) in poly_sizes.iter().enumerate() {
        let n = size as usize;
        for edge_idx in 0..n {
            let ai = offset + edge_idx * 2;
            let bi = offset + ((edge_idx + 1) % n) * 2;
            edges.push(Edge {
                poly: poly_idx,
                edge: edge_idx,
                a: (points_flat[ai], points_flat[ai + 1]),
                b: (points_flat[bi], points_flat[bi + 1]),
            });
        }
        offset += n * 2;
    }

    let mut crossings: Vec<[usize; 4]> = Vec::new();

    for i in 0..edges.len() {
        for j in (i + 1)..edges.len() {
            let e1 = &edges[i];
            let e2 = &edges[j];

            // Skip edges that are adjacent within the same polygon
            if e1.poly == e2.poly {
                let n = poly_sizes[e1.poly] as usize;
                let diff = (e1.edge as isize - e2.edge as isize).unsigned_abs();
                if diff == 1 || diff == n - 1 {
                    continue;
                }
            }

            if segments_cross(
                e1.a.0, e1.a.1, e1.b.0, e1.b.1,
                e2.a.0, e2.a.1, e2.b.0, e2.b.1,
            ) {
                crossings.push([e1.poly, e1.edge, e2.poly, e2.edge]);
            }
        }
    }

    let valid = crossings.is_empty();
    let crossing_json: Vec<String> = crossings
        .iter()
        .map(|c| format!("[{},{},{},{}]", c[0], c[1], c[2], c[3]))
        .collect();

    format!(
        "{{\"valid\":{},\"crossings\":[{}]}}",
        valid,
        crossing_json.join(",")
    )
}

// ═════════════════════════════════════════════════════════════════════════════
// FOLD AND CUT THEOREM  —  implementation stub
// ═════════════════════════════════════════════════════════════════════════════
//
// The fold-and-cut theorem (Demaine, Demaine & Lubiw 1998/1999) guarantees
// that *any* straight-line polygon can be produced by folding a sheet of paper
// flat and making a single straight cut.
//
// The canonical algorithm works via the **straight-skeleton** of the polygon:
//   1. Compute the straight skeleton of the input shape (including holes).
//   2. Each skeleton arc becomes a crease line in the paper.
//   3. Determine mountain/valley assignment for each crease so the folded
//      layers line up and a single cut separates the desired silhouette.
//   4. Optionally, translate/rotate the crease pattern to fit on the chosen
//      paper size.
//
// Suggested reading:
//   • E. Demaine, M. Demaine, A. Lubiw — "Folding and Cutting Paper" (1999)
//   • E. Demaine, J. O'Rourke — "Geometric Folding Algorithms" ch. 17 (2007)
//
// Input format (same as `validate_polygons`):
//   points_flat: [x₀,y₀, x₁,y₁, …] for all polygons concatenated
//   poly_sizes:  [n₀, n₁, …]
//
// Output:
//   JSON array of fold-line objects:
//   [ { "x1":f, "y1":f, "x2":f, "y2":f, "kind":"mountain"|"valley" }, … ]
//   Return an empty array `[]` until the algorithm is implemented.
// ═════════════════════════════════════════════════════════════════════════════

#[wasm_bindgen]
pub fn compute_fold_lines(_points_flat: &[f64], _poly_sizes: &[u32]) -> String {
    // TODO: implement the straight-skeleton fold-and-cut algorithm.
    "[]".to_string()
}
