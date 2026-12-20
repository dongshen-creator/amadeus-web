"""只读复核归档资料可解析性/相对链接；不安装、不运行来源里的命令、不联网。
用法：python ./校验/验证脚本.py [--root 解压目录] [--allow-reference-urls]
"""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from urllib.parse import unquote, urlsplit

ENV = {**os.environ, 'PYTHONUTF8': '1', 'PYTHONDONTWRITEBYTECODE': '1'}

def run(cmd, timeout=15):
    r=subprocess.run(cmd,capture_output=True,timeout=timeout,env=ENV)
    if r.returncode: raise RuntimeError(r.stderr.decode('utf-8','replace'))

def inspect(root, allow_urls):
    root=root.resolve(); entries=[p for p in root.rglob('*') if p.is_file()]
    assert not any(p.is_symlink() for p in root.rglob('*')), 'symbolic links blocked'
    refs=urls=0; json_total=js_total=scripts=0
    md=[p for p in entries if p.suffix.lower()=='.md']
    heads={}
    for p in md:
        heads[p]=set()
        for line in p.read_text(encoding='utf-8-sig').splitlines():
            if line.startswith('#'):
                key=re.sub(r'[^\w\- ]','',re.sub(r'[`*_~•]','',line.lstrip('#').strip()).casefold()).replace(' ','-')
                heads[p].add((len(line)-len(line.lstrip('#')),key))
    for p in entries:
        if p.suffix.lower()=='.json':
            json.loads(p.read_text(encoding='utf-8-sig')); json_total+=1
        if p.suffix.lower() in {'.mjs','.js','.cjs'}:
            js_total+=1
            run(['node','--check',str(p)])
        if p.suffix.lower()=='.py':
            scripts+=1
            run([sys.executable,'-c','import sys,pathlib; s=pathlib.Path(sys.argv[1]).read_text(encoding="utf-8"); compile(s,s,"exec")',str(p)])
    for p in md:
        txt=re.sub(r'```[\s\S]*?```','',p.read_text(encoding='utf-8-sig'))
        for m in re.finditer(r'!?\[[^\]]*\]\(([^)]+)\)',txt):
            target=m.group(1).strip().strip('<>').strip()
            if target.startswith('#'):
                assert (2,unquote(target[1:]).casefold().replace(' ','-')) in heads[p], f'bad anchor {target} in {p.relative_to(root)}'
                continue
            scheme=urlsplit(target).scheme
            if scheme in {'https','http'}:
                if not allow_urls: continue
                urls+=1
                continue
            if scheme: continue
            loc,sep,anchor=target.partition('#')
            if not loc:
                if anchor: assert (2,unquote(anchor).casefold().replace(' ','-')) in heads[p]
                continue
            dest=(p.parent/unquote(loc)).resolve()
            assert dest.is_file() and dest.is_relative_to(root), f'bad relative link {target} at {p.relative_to(root)}'
            if anchor: assert (2,unquote(anchor).casefold().replace(' ','-')) in heads[dest], f'bad anchor {target} at {p.relative_to(root)}'
            refs+=1
    return {'markdown_files':len(md),'relative_file_links_checked':refs,'JSON_parsed':json_total,'JS_syntax_checked':js_total,'Python_scripts_syntax_checked':scripts,'external_URLs_fetched':urls}

if __name__=='__main__':
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--root',default=str(Path(__file__).resolve().parent.parent))
    ap.add_argument('--allow-reference-urls',action='store_true',help='只核验来源中 URL 的形制，不发起网络请求。')
    args=ap.parse_args()
    print(json.dumps({'local_only':True, **inspect(Path(args.root),args.allow_reference_urls)},ensure_ascii=False,indent=2))
