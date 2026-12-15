"""Write a copy of study_preds.npz whose 'base' is another config, so evaluate.py's paired drops read
'today's skew' (E train 30%) against deeper masks. Usage: python -I rebase.py <in.npz> <ref config> <out.npz> <configs...>"""
import sys, numpy as np
z = np.load(sys.argv[1], allow_pickle=True)
ref, out, keep = sys.argv[2], sys.argv[3], sys.argv[4:]
d = {k: z[k] for k in z.files if not k.startswith("p__")}
d["p__base"] = z["p__" + ref]
for c in keep:
    d["p__" + c] = z["p__" + c]
np.savez_compressed(out, **d)
