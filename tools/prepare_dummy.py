#!/usr/bin/env python3
"""Prepare crash dummy assets from Hugo's dummy.zip (sandbox only).

Dummy: seated, unrigged, 2 meshes -> segmented into articulated parts by
nearest-bone assignment. Outputs are binary + .b64 siblings (GitHub
UTF-8 push route), each file <= 3.4 MiB. Licence copied verbatim.
"""
import base64, io, json, math, os, struct, zipfile
import numpy as np
from PIL import Image, ImageFilter

ROOT = "/home/hatch/workspace/proactivity/iter2/public/models"
CT = {5120:'b',5121:'B',5122:'h',5123:'H',5125:'I',5126:'f'}
NC = {'SCALAR':1,'VEC2':2,'VEC3':3,'VEC4':4}

def load(name):
    z = zipfile.ZipFile(f"/home/hatch/workspace/user/files/{name}.zip")
    d = json.loads(z.read("scene.gltf")); buf = z.read("scene.bin")
    def acc(i):
        a = d["accessors"][i]; bv = d["bufferViews"][a["bufferView"]]
        dt = np.dtype(CT[a["componentType"]]); n = NC[a["type"]]
        off = bv.get("byteOffset",0)+a.get("byteOffset",0); stride = bv.get("byteStride")
        if stride and stride != dt.itemsize*n:
            arr = np.lib.stride_tricks.as_strided(
                np.frombuffer(buf,dtype=np.uint8,offset=off),
                shape=(a["count"],n),strides=(stride,dt.itemsize)).view(dt).reshape(a["count"],n).copy()
        else:
            arr = np.frombuffer(buf,dtype=dt,count=a["count"]*n,offset=off).reshape(a["count"],n).copy()
        if a.get("normalized"):
            arr = arr.astype(np.float32)/(255 if dt==np.uint8 else 65535)
        return arr
    def mat(n):
        if "matrix" in n: return np.array(n["matrix"],float).reshape(4,4).T
        T=np.eye(4); T[:3,3]=n.get("translation",[0,0,0])
        x,y,zz,w=n.get("rotation",[0,0,0,1]); R=np.eye(4)
        R[:3,:3]=[[1-2*(y*y+zz*zz),2*(x*y-zz*w),2*(x*zz+y*w)],
                  [2*(x*y+zz*w),1-2*(x*x+zz*zz),2*(y*zz-x*w)],
                  [2*(x*zz-y*w),2*(y*zz+x*w),1-2*(x*x+y*y)]]
        return T@R@np.diag([*n.get("scale",[1,1,1]),1])
    parents={}
    for i,n in enumerate(d["nodes"]):
        for c in n.get("children",[]): parents[c]=i
    worlds={}
    def world(i):
        if i not in worlds:
            m=mat(d["nodes"][i]); worlds[i]=world(parents[i])@m if i in parents else m
        return worlds[i]
    prims=[]
    for i,n in enumerate(d["nodes"]):
        if "mesh" not in n: continue
        W=world(i)
        for pr in d["meshes"][n["mesh"]]["primitives"]:
            pos=acc(pr["attributes"]["POSITION"]).astype(np.float64)
            pos=(W[:3,:3]@pos.T).T+W[:3,3]
            nrm=None
            if "NORMAL" in pr["attributes"]:
                nrm=acc(pr["attributes"]["NORMAL"]).astype(np.float64)
                nrm=(W[:3,:3]@nrm.T).T
                nrm/=np.maximum(np.linalg.norm(nrm,axis=1,keepdims=True),1e-9)
            prims.append(dict(name=n.get("name"),pr=pr,pos=pos,nrm=nrm,acc=acc))
    return z,d,prims

def write_b64(path, data: bytes):
    with open(path,"wb") as f: f.write(data)
    with open(path+".b64","w") as f: f.write(base64.b64encode(data).decode())
    print(path, len(data), "b64", os.path.getsize(path+".b64"))

# ---------------------------------------------------------------- dummy
# Source axes: x = backward(+), y = up, z = lateral. Seated pose.
JOINTS = {  # name: source-space position
  "pelvis":[0.44,0.38,0.0], "chest":[0.45,0.66,0.0], "neck":[0.44,0.79,0.0],
  "head":[0.435,0.93,0.0],
  "shoulderL":[0.46,0.73,0.185], "elbowL":[0.415,0.515,0.20], "handL":[0.235,0.365,0.20],
  "shoulderR":[0.46,0.73,-0.185], "elbowR":[0.415,0.515,-0.20], "handR":[0.235,0.365,-0.20],
  "hipL":[0.42,0.365,0.10], "kneeL":[0.03,0.365,0.115], "footL":[-0.055,0.085,0.115],
  "hipR":[0.42,0.365,-0.10], "kneeR":[0.03,0.365,-0.115], "footR":[-0.055,0.085,-0.115],
}
PARTS = [  # part name, joint A, joint B (geometry stored rel. to A, source axes)
  ("pelvis","pelvis","chest"), ("torso","pelvis","neck"), ("head","neck","head"),
  ("upperArmL","shoulderL","elbowL"), ("forearmL","elbowL","handL"),
  ("upperArmR","shoulderR","elbowR"), ("forearmR","elbowR","handR"),
  ("thighL","hipL","kneeL"), ("shinL","kneeL","footL"),
  ("thighR","hipR","kneeR"), ("shinR","kneeR","footR"),
]
def seg_dist(p,a,b):
    ab=b-a; t=np.clip(((p-a)@ab)/max(ab@ab,1e-9),0,1)
    return np.linalg.norm(p-(a+t[:,None]*ab),axis=1)

def build_dummy():
    z,d,prims = load("dummy")
    bones=[(name,np.array(JOINTS[a]),np.array(JOINTS[b])) for name,a,b in PARTS]
    # torso bone pelvis->neck would swallow pelvis; shrink its span for assignment
    assign_bones=[]
    for name,a,b in bones:
        if name=="pelvis": assign_bones.append((name,a,a+(b-a)*0.35))
        elif name=="torso": assign_bones.append((name,a+(b-a)*0.30,b))
        else: assign_bones.append((name,a,b))
    part_tris={name:[] for name,_,_ in PARTS}  # (pos3, nrm3, dark)
    for prim in prims:
        idx=prim["acc"](prim["pr"]["indices"]).reshape(-1,3)
        tri=prim["pos"][idx]; cen=tri.mean(1)
        dark = 1 if prim["pr"].get("material")==1 else 0
        dists=np.stack([seg_dist(cen,a,b) for _,a,b in assign_bones],axis=1)
        # Region masks stop torso triangles being claimed by arm bones
        # (they became spikes when the arm rotated to the wheel).
        names=[n for n,_,_ in assign_bones]
        cx,cy,cz=cen[:,0],cen[:,1],cen[:,2]
        allowed=np.zeros_like(dists,dtype=bool)
        for bi,name in enumerate(names):
            if name=='head': allowed[:,bi]=(cy>0.74)&(np.abs(cz)<0.15)
            elif name in ('torso','pelvis'): allowed[:,bi]=(np.abs(cz)<0.165)&(cx>0.28)
            elif name.startswith('upperArm'):
                side=1 if name.endswith('L') else -1
                allowed[:,bi]=(cz*side>0.115)&(cy>0.42)
            elif name.startswith('forearm'):
                side=1 if name.endswith('L') else -1
                allowed[:,bi]=(cz*side>0.10)&(cy<0.58)&(cx<0.50)
            elif name.startswith('thigh'):
                side=1 if name.endswith('L') else -1
                allowed[:,bi]=(cz*side>0.025)&(cy<0.50)&(cx<0.52)
            elif name.startswith('shin'):
                side=1 if name.endswith('L') else -1
                allowed[:,bi]=(cz*side>0.025)&(cy<0.42)&(cx<0.14)
        dists=np.where(allowed,dists,1e9)
        choice=np.argmin(dists,axis=1)
        none_allowed=~allowed.any(axis=1)
        if none_allowed.any():
            raw=np.stack([seg_dist(cen,a,b) for _,a,b in assign_bones],axis=1)
            choice[none_allowed]=np.argmin(raw[none_allowed],axis=1)
        for ti,t in enumerate(tri):
            name=PARTS[choice[ti]][0]
            nrm=prim["nrm"][idx[ti]] if prim["nrm"] is not None else np.tile([0,1,0],(3,1))
            part_tris[name].append((t,nrm,dark))
    out=bytearray(); meta={"joints":JOINTS,"parts":[]}
    for name,a,b in PARTS:
        tris=part_tris[name]; origin=np.array(JOINTS[a])
        verts=[]; 
        for t,nrm,dark in tris:
            for v in range(3):
                p=t[v]-origin; n=nrm[v]
                verts.append([p[0],p[1],p[2],n[0],n[1],n[2],dark])
        arr=np.array(verts,dtype=np.float32)
        meta["parts"].append(dict(name=name,a=a,b=b,offset=len(out),count=len(arr)))
        out+=arr.tobytes()
        print("dummy part",name,"tris",len(tris))
    os.makedirs(f"{ROOT}/crash_dummy",exist_ok=True)
    write_b64(f"{ROOT}/crash_dummy/parts.bin",bytes(out))
    with open(f"{ROOT}/crash_dummy/parts.json","w") as f: json.dump(meta,f)
    with open(f"{ROOT}/crash_dummy/license.txt","wb") as f: f.write(z.read("license.txt"))

if __name__ == "__main__":
    build_dummy()
