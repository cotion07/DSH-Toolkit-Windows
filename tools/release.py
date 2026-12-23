"""Reproducible allow-list release for a clean source checkout, Python >= 3.10."""
from pathlib import Path
from html.parser import HTMLParser
import argparse, hashlib, json, os, re, zipfile

PROJECT=Path(__file__).resolve().parents[1]
VERSION=json.loads((PROJECT/'package.json').read_text('utf8'))['version']
if not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+(?:-rc\.[0-9]+)?',VERSION):
    raise ValueError('Unsupported release version')
COMMON=['Start.cmd','使用说明.html','搜索说明.html','LICENSE','SECURITY.md','THIRD_PARTY.md','VERIFICATION.md']
COMMON+=['app/'+x for x in 'chat.mjs cli-chat.mjs deps.mjs gateway.mjs main.mjs manage.mjs options.mjs stack.mjs native.mjs native-fetch.mjs native-packages.json cockpit-setup.mjs components.mjs existing.mjs updates.mjs native-upgrade.mjs versions.json'.split()]
COMMON+=['app/plugin/'+x for x in 'account.mjs exa-schema.json exa.mjs guard.mjs hooks.json index.mjs package.json router.mjs workbuddy.mjs'.split()]
COMMON+=['app/priority/'+x for x in 'chat-priority.mjs gateway.mjs index.mjs route.mjs worker.mjs'.split()]
SOURCE=COMMON+['.gitignore','.gitattributes','.github/workflows/test.yml','package.json','README.md','tools/release.py']
SOURCE+=['tests/'+x for x in 'cli-chat.test.mjs desktop.mjs gateway.test.mjs integration.mjs native.test.mjs native-fetch.test.mjs native-smoke.mjs priority.test.mjs cockpit-setup.test.mjs components.test.mjs existing.test.mjs native-upgrade.test.mjs search.test.mjs search-fallback.test.mjs'.split()]
PATTERN=re.compile(r'(?i)sk-[a-z0-9_-]{20,}|bearer\s+[a-z0-9._-]{18,}|-----BEGIN [A-Z ]*PRIVATE KEY|eyJ[\w-]{20,}\.|[a-z]:[\\/]+users[\\/]+(?!public[\\/])|workbuddy_ai_[0-9a-f]{64}|[A-Z0-9._%+-]+@(?:gmail|qq|outlook|hotmail)\.com|(?:admin_password|redis_password)=[a-z0-9_.-]{8,}')
def require(ok,info):
    if not ok:raise ValueError(info)
class Page(HTMLParser):
    def __init__(self):
        super().__init__()
        self.ids=[];self.refs=[];self.stack=[]
    def handle_starttag(self,tag,attrs):
        require(tag not in ['script','iframe','object','embed','base'],'Unexpected external content')
        if tag not in ['meta','br','img','link','input','hr']:self.stack.append(tag)
        a=dict(attrs)
        if a.get('id'):self.ids.append(a['id'])
        if a.get('href'):self.refs.append(a['href'])
    def handle_endtag(self,tag):
        require(self.stack and self.stack.pop()==tag,'Mismatched '+tag)
def collect():
    blobs={}
    for rel in SOURCE:
        p=PROJECT/rel
        require(p.resolve().is_relative_to(PROJECT) and p.is_file() and not p.is_symlink(),rel)
        content=p.read_text('utf-8')
        require(not PATTERN.search(content),'Unexpected credential or private path in '+rel)
        if rel.endswith('.json'):json.loads(content)
        if rel.endswith('.html'):
            v=Page();v.feed(content);v.close()
            require(not v.stack and len(v.ids)==len(set(v.ids)),rel)
            for a in v.refs:
                require(a in COMMON or a.startswith(('https://','http://127.0.0.1:18090/')) or a.startswith('#') and a[1:] in v.ids,'Bad link '+a)
        if rel.endswith('.cmd'):content=content.replace('\n','\r\n')
        blobs[rel]=content.encode('utf-8')
    return blobs
def build(out,kind,names,blobs):
    slug='DSH-Toolkit-'+kind+'-'+VERSION
    dest=out/(slug+'.zip')
    stage=out/(slug+'.tmp')
    with zipfile.ZipFile(stage,'w',compression=zipfile.ZIP_DEFLATED,compresslevel=9) as z:
        for file in sorted(names):
            info=zipfile.ZipInfo(slug+'/'+file,date_time=(2026,1,1,0,0,0))
            info.create_system=3;info.external_attr=0o100644<<16
            z.writestr(info,blobs[file],compress_type=zipfile.ZIP_DEFLATED,compresslevel=9)
    with zipfile.ZipFile(stage) as z:
        require(z.testzip() is None and len(z.namelist())==len(names),'ZIP check failed')
        for file in names:require(z.read(slug+'/'+file)==blobs[file],file)
    os.replace(stage,dest)
    print(hashlib.sha256(dest.read_bytes()).hexdigest(),dest.name,len(names),'files')
if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--check',action='store_true')
    args=parser.parse_args()
    blobs=collect()
    print('Verified allowlist, JSON, HTML, links and credential checks')
    if not args.check:
        out=PROJECT/'dist';out.mkdir(exist_ok=True)
        build(out,'Windows',COMMON,blobs)
        build(out,'Source',SOURCE,blobs)
