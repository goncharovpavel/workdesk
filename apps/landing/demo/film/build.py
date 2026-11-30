import sys, subprocess, json
src, capdir, out = sys.argv[1:4]
F = 30
S = [  # (start_s, end_s, speed, step)
 (11.0,14.5,1,1),(14.5,22.3,4,1),(22.3,36.6,2,1),(36.6,38.4,1,1),(38.4,44.0,4,1),
 (44.0,45.5,1,2),(45.5,49.3,4,2),(49.3,51.5,1,2),(51.5,55.0,3,2),(55.0,58.6,1,2),(58.6,60.4,3,2),
 (60.4,61.3,2,3),(61.3,1977/F,1,3),(2013/F,2079/F,1,3),(2102/F,74.5,1,3),(74.5,84.6,4,3),
 (84.6,85.5,1,4),(85.5,90.7,4,4),(90.7,94.3,1.8,4),(94.3,96.0,4,4),(96.0,97.4,1.8,4),(97.4,100.4,4,4),(100.4,106.6,1.8,4),(106.6,108.8,2,4),(108.8,117.5,1,4),
]
parts=[]; t=0; ranges={}
for i,(a,b,sp,st) in enumerate(S):
    fa, fb = round(a*F), round(b*F)
    parts.append(f"[0:v]trim=start_frame={fa}:end_frame={fb},setpts=(PTS-STARTPTS)/{sp},fps={F}[v{i}]")
    d=(fb-fa)/F/sp
    r=ranges.setdefault(st,[t,t]); r[1]=t+d; t+=d
fc=";".join(parts)+";"+"".join(f"[v{i}]" for i in range(len(S)))+f"concat=n={len(S)}:v=1:a=0[cat];[cat]pad=iw:ih+60:0:60:0xF3F5F7[p]"
last="p"
for st,(a,b) in sorted(ranges.items()):
    fc+=f";[{st}:v]format=rgba[c{st}];[{last}][c{st}]overlay=0:0:enable='between(t,{a:.3f},{b+0.05:.3f})'[o{st}]"; last=f"o{st}"
fc+=f";[{last}]format=yuv420p[out]"
args=["ffmpeg","-v","error","-y","-i",src]+sum([["-loop","1","-i",f"{capdir}/s{k}.png"] for k in (1,2,3,4)],[])+["-filter_complex",fc,"-map","[out]","-t",f"{t:.3f}","-c:v","libx264","-preset","veryslow","-crf","12","-an",out]
print(json.dumps({k:[round(x,2) for x in v] for k,v in ranges.items()}), round(t,2), file=sys.stderr)
subprocess.run(args,check=True)
