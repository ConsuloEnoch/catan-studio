"""CUDA inference for the frozen numeric LightGBM binary teacher."""

from __future__ import annotations

import os
import sys
from functools import cache, cached_property
from importlib import import_module
from importlib.util import find_spec
from pathlib import Path
from typing import Any

import numpy as np

from catan_coach.domain.prediction import FeatureMatrix, Probabilities
from catan_coach.models.gbdt import GbdtModel

# One example per block, one thread per tree. Keep the host model's tree order
# when summing so that close moves are not decided by a parallel reduction.
_KERNEL = r"""
extern "C" __global__ void forest(
    const double* x, const int* roots, const int* nodes, const double* values,
    const double* knots, double* output, int width, int trees, int count
) {
    __shared__ double leaves[1024];
    int tree = threadIdx.x;
    const double* row = x + (long long)blockIdx.x * width;
    if (tree < trees) {
        int node = roots[tree];
        while (nodes[3*node] >= 0) {
            double value = row[nodes[3*node]];
            if (isnan(value)) value = 0.0;
            node = nodes[3*node + (value <= values[node] ? 1 : 2)];
        }
        leaves[tree] = values[node];
    }
    __syncthreads();
    if (tree != 0) return;
    double sum = 0.0;
    for (int i = 0; i < trees; i++) sum += leaves[i];
    double p = 1.0 / (1.0 + exp(-sum));
    int lo = 0, hi = count;
    while (lo < hi) {
        int mid = (lo + hi) / 2;
        if (knots[2*mid] <= p) lo = mid + 1;
        else hi = mid;
    }
    if (lo == 0) p = knots[1];
    else if (lo == count) p = knots[2*count-1];
    else {
        double x0 = knots[2*lo-2], y0 = knots[2*lo-1];
        double slope = (knots[2*lo+1] - y0) / (knots[2*lo] - x0);
        p = y0 + slope * (p - x0);
    }
    output[blockIdx.x] = fmin(1.0, fmax(0.0, p));
}
"""


@cache
def _dll_directory(lib: Path) -> object:
    # Retain the directory handle for the lifetime of this worker.
    if sys.platform != "win32":
        raise RuntimeError("DLL lookup is only needed on Windows")
    return os.add_dll_directory(str(lib))


@cache
def _runtime() -> Any:
    # Reuse the CUDA runtime bundled with the training wheel on Windows. NVRTC
    # cannot open non-ASCII temporary paths on some systems.
    if sys.platform == "win32":
        os.environ.setdefault("CUPY_CACHE_IN_MEMORY", "1")
        spec = find_spec("torch")
        if spec and spec.origin:
            lib = Path(spec.origin).parent / "lib"
            if (lib / "nvrtc64_120_0.dll").is_file():
                os.environ.setdefault("CUDA_PATH", str(lib.parent))
                _dll_directory(lib)
    try:
        cp = import_module("cupy")
        if cp.cuda.runtime.getDeviceCount() < 1:
            raise RuntimeError("no CUDA device")
        return cp
    except (ImportError, OSError, RuntimeError) as exc:
        raise RuntimeError("CUDA tree inference requires CuPy and a working CUDA device") from exc


def _flatten(model: dict[str, Any], width: int) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    trees = model["tree_info"]
    if (
        model["objective"] != "binary sigmoid:1"
        or model["num_tree_per_iteration"] != 1
        or model.get("average_output")
        or not 1 <= len(trees) <= 1024
    ):
        raise ValueError("unsupported CUDA teacher objective or tree count")
    nodes: list[tuple[int, int, int]] = []
    values: list[float] = []

    def visit(node: dict[str, Any]) -> int:
        i = len(nodes)
        nodes.append((-1, 0, 0))
        if "leaf_value" in node:
            if node.get("leaf_features"):
                raise ValueError("linear leaves are unsupported")
            values.append(node["leaf_value"])
        else:
            col = node["split_feature"]
            if (
                node["decision_type"] != "<="
                or node["missing_type"] != "None"
                or not 0 <= col < width
            ):
                raise ValueError("expected numeric splits without special missing values")
            values.append(node["threshold"])
            nodes[i] = (col, visit(node["left_child"]), visit(node["right_child"]))
        return i

    roots = [visit(tree["tree_structure"]) for tree in trees]
    return np.asarray(roots, np.int32), np.asarray(nodes, np.int32), np.asarray(values, np.float64)


class CudaTeacher(GbdtModel):
    """Load the exact same text model and sidecar, with resident CUDA weights."""

    batch_search = True

    @cached_property
    def _forest(self) -> tuple[Any, ...]:
        cp = _runtime()
        roots, nodes, values = _flatten(self._booster.dump_model(), self.width)
        calibration = self.probability_map
        points = calibration.knots if calibration else ((0.0, 0.0), (1.0, 1.0))
        knots = np.asarray(points, dtype=np.float64)
        kernel = cp.RawKernel(_KERNEL, "forest", options=("--fmad=false",))
        return kernel, cp.asarray(roots), cp.asarray(nodes), cp.asarray(values), cp.asarray(knots)

    def predict(self, features: FeatureMatrix) -> Probabilities:
        matrix = np.ascontiguousarray(self._aligned(features))
        if not len(matrix):
            return np.empty(0, dtype=np.float64)
        cp = _runtime()
        kernel, roots, nodes, values, knots = self._forest
        rows = cp.asarray(matrix)
        out = cp.empty(len(matrix), dtype=np.float64)
        threads = (len(roots) + 31) // 32 * 32
        kernel(
            (len(matrix),),
            (threads,),
            (
                rows,
                roots,
                nodes,
                values,
                knots,
                out,
                np.int32(matrix.shape[1]),
                np.int32(len(roots)),
                np.int32(len(knots)),
            ),
        )
        return np.asarray(out.get(), dtype=np.float64)
