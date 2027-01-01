"""Build a self-hosted, on-demand, int8 browser version of our pinned FinBERT model."""
from __future__ import annotations
import argparse
import base64
import hashlib
import json
from pathlib import Path
import tarfile
import shutil

import numpy as np
import onnx
from onnx import TensorProto as T, helper, numpy_helper
import requests
from safetensors.numpy import load_file
from .build import MODEL, REVISION, verify_model

ORT = "onnxruntime-web-1.22.0.tgz"
INTEGRITY = "Ud/+EBo6mhuaQWt/OjaOk0iNWjXqJoeeMFr6xQEERZdIZH2OWpGzuujz7lfuOBjUa6TEE/sc4nb7Da5dNL34fg=="
RUNTIME = ("ort.wasm.min.mjs","ort-wasm-simd-threaded.mjs","ort-wasm-simd-threaded.wasm")


def graph(weights: dict[str,np.ndarray]) -> bytes:
    # One sequence per call. No padding means padding tokens never enter attention.
    nodes, tensors = [], []
    def tensor(array):
        name=f"w{len(tensors)}"
        tensors.append(numpy_helper.from_array(np.asarray(array),name))
        return name

    def op(kind,*inputs,n=1,**attrs):
        names=[f"x{len(nodes)}_{i}" for i in range(n)]
        nodes.append(helper.make_node(kind,list(inputs),names,**attrs))
        return names[0] if n==1 else names

    def quant(w):
        scale=np.maximum(np.max(abs(w),axis=1)/127,np.float32(1e-12))
        return np.rint(w/scale[:,None]).clip(-127,127).astype(np.int8),scale

    zero=tensor(np.int8(0))
    def linear(x,prefix):
        # Per-output-channel weights, dynamic per-activation quantization.
        w,scale=quant(weights[prefix+".weight"])
        value,factor,zp=op("DynamicQuantizeLinear",x,n=3)
        mm=op("MatMulInteger",value,tensor(w.T.copy()),zp,zero)
        fp=op("Mul",op("Cast",mm,to=T.FLOAT),op("Mul",factor,tensor(scale)))
        return op("Add",fp,tensor(weights[prefix+".bias"]))

    def norm(x,prefix):
        return op("LayerNormalization",x,tensor(weights[prefix+".weight"]),
                  tensor(weights[prefix+".bias"]),axis=-1,epsilon=1e-12)

    heads=tensor(np.array([-1,12,64],np.int64))
    flat=tensor(np.array([-1,768],np.int64))
    def split(x,perm):
        return op("Transpose",op("Reshape",x,heads),perm=perm)

    p="bert.embeddings."
    w,scale=quant(weights[p+"word_embeddings.weight"])
    words=op("Mul",op("Cast",op("Gather",tensor(w),"ids"),to=T.FLOAT),
             op("Gather",tensor(scale[:,None]),"ids"))
    offsets=weights[p+"position_embeddings.weight"]+weights[p+"token_type_embeddings.weight"][0]
    x=norm(op("Add",words,op("Gather",tensor(offsets),"positions")),p+"LayerNorm")
    inv=tensor(np.float32(1/8))
    half=tensor(np.float32(.5))
    one=tensor(np.float32(1.))
    root=tensor(np.float32(1/np.sqrt(2)))
    for i in range(12):
        p=f"bert.encoder.layer.{i}."
        a=p+"attention."
        q=split(linear(x,a+"self.query"),[1,0,2])
        k=split(linear(x,a+"self.key"),[1,2,0])
        v=split(linear(x,a+"self.value"),[1,0,2])
        scores=op("Softmax",op("Mul",op("MatMul",q,k),inv),axis=-1)
        context=op("Reshape",op("Transpose",op("MatMul",scores,v),perm=[1,0,2]),flat)
        x=norm(op("Add",x,linear(context,a+"output.dense")),a+"output.LayerNorm")
        h=linear(x,p+"intermediate.dense")
        gelu=op("Mul",op("Mul",half,h),op("Add",one,op("Erf",op("Mul",root,h))))
        x=norm(op("Add",x,linear(gelu,p+"output.dense")),p+"output.LayerNorm")
    cls=op("Gather",x,tensor(np.array([0],np.int64)))
    pooled=op("Tanh",linear(cls,"bert.pooler.dense"))
    logits=op("Add",op("MatMul",pooled,tensor(weights["classifier.weight"].T)),tensor(weights["classifier.bias"]))
    nodes.append(helper.make_node("Softmax",[logits],["probabilities"],axis=-1))
    args=[helper.make_tensor_value_info(k,T.INT32,["tokens"]) for k in ["ids","positions"]]
    result=helper.make_tensor_value_info("probabilities",T.FLOAT,[1,3])
    g=helper.make_graph(nodes,"Vector Chinese FinBERT int8",args,[result],tensors)
    model=helper.make_model(g,opset_imports=[helper.make_opsetid("",17)],ir_version=9)
    onnx.checker.check_model(model)
    return model.SerializeToString()


def export(root: Path, runtime: Path, out: Path) -> None:
    verify_model(root)
    if not runtime.exists():
        r=requests.get(f"https://registry.npmjs.org/onnxruntime-web/-/{ORT}",timeout=90)
        r.raise_for_status()
        runtime.write_bytes(r.content)
    with runtime.open("rb") as src:
        if base64.b64encode(hashlib.file_digest(src,"sha512").digest()).decode()!=INTEGRITY:
            raise ValueError("Unexpected ONNX web runtime")
    out.mkdir(parents=True,exist_ok=True)
    with tarfile.open(runtime) as bundle:
        for file in RUNTIME:
            with bundle.extractfile("package/dist/"+file) as f:
                (out/file).write_bytes(f.read())
    for notice in Path("licenses").glob("*.txt"):
        shutil.copyfile(notice,out/notice.name)
    raw=graph(load_file(str(root/"model.safetensors")))
    size=16*1024*1024
    files=[]
    for start in range(0,len(raw),size):
        part=raw[start:start+size]
        digest=hashlib.sha256(part).hexdigest()
        (out/(digest+".bin")).write_bytes(part)
        files.append(digest)
    shutil.copyfile(root/"vocab.txt",out/"vocab.txt")
    info={"model":MODEL,"revision":REVISION,"parts":files,"bytes":len(raw)}
    (out/"manifest.json").write_text(json.dumps(info),encoding="utf-8")
    print("Checked int8 graph, exported",len(raw),"bytes")


if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("--model-dir",type=Path,default=Path(".cache/finbert"))
    p.add_argument("--runtime",type=Path,default=Path(".cache")/ORT)
    p.add_argument("--out",type=Path,default=Path("dist/ai"))
    a=p.parse_args()
    export(a.model_dir,a.runtime,a.out)
