#!/usr/bin/env python3
"""Builds dist/: the .vsix, the Chrome zip and the all-in-one zip. No network, no npm."""
import json, os, re, shutil, zipfile
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); V = os.path.join(ROOT, 'vscode'); C = os.path.join(ROOT, 'chrome'); D = os.path.join(ROOT, 'dist')
pkg = json.load(open(os.path.join(V, 'package.json'), encoding='utf-8')); ver = pkg['version']
mf = json.load(open(os.path.join(C, 'manifest.json'), encoding='utf-8'))
cver = mf['version']   # the Chrome companion has its own version number, kept in step with the extension at every release
assert ("SB_VERSION = '%s'" % cver) in open(os.path.join(C, 'bg/config.js'), encoding='utf-8').read(), 'SB_VERSION out of date'
assert ("VERSION = '%s'" % ver) in open(os.path.join(V, 'src/host.js'), encoding='utf-8').read(), 'host VERSION out of date'
shutil.rmtree(D, ignore_errors=True); os.makedirs(D)
skip = lambda rel: rel.endswith('.test.js') or rel.startswith('tests/') or rel.startswith('.vscode/') or rel in ('.vscodeignore',)
rename = {'README.md': 'readme.md', 'CHANGELOG.md': 'changelog.md'}
files = []
for r, _, fs in os.walk(V):
    for f in fs:
        rel = os.path.relpath(os.path.join(r, f), V).replace(os.sep, '/')
        if not skip(rel): files.append(rel)
files.sort()
types = '<?xml version="1.0" encoding="utf-8"?>\n<Types><Default Extension=".json" ContentType="application/json"/><Default Extension=".js" ContentType="application/javascript"/><Default Extension=".css" ContentType="text/css"/><Default Extension=".html" ContentType="text/html"/><Default Extension=".svg" ContentType="image/svg+xml"/><Default Extension=".md" ContentType="text/markdown"/><Default Extension=".txt" ContentType="text/plain"/><Default Extension=".vsixmanifest" ContentType="text/xml"/></Types>'
vm = '''<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="%s" Version="%s" Publisher="%s"/>
    <DisplayName>%s</DisplayName>
    <Description xml:space="preserve">%s</Description>
    <Tags>ai,llm,router,deepseek,gemini,claude,chatgpt,mistral,openai-compatible</Tags>
    <Categories>AI,Programming Languages,Other</Categories>
    <GalleryFlags>Public</GalleryFlags>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="%s"/>
      <Property Id="Microsoft.VisualStudio.Code.ExtensionDependencies" Value=""/>
      <Property Id="Microsoft.VisualStudio.Code.ExtensionPack" Value=""/>
      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="workspace"/>
      <Property Id="Microsoft.VisualStudio.Code.LocalizedLanguages" Value=""/>
      <Property Id="Microsoft.VisualStudio.Services.GitHubFlavoredMarkdown" Value="true"/>
    </Properties>
    <License>extension/LICENSE.txt</License>
  </Metadata>
  <Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation>
  <Dependencies/>
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/>
    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/readme.md" Addressable="true"/>
    <Asset Type="Microsoft.VisualStudio.Services.Content.Changelog" Path="extension/changelog.md" Addressable="true"/>
    <Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/LICENSE.txt" Addressable="true"/>
  </Assets>
</PackageManifest>''' % (pkg['name'], ver, pkg.get('publisher', 'switchboard-dev'), pkg.get('displayName', 'AI Switchboard'), pkg['description'].replace('&', '&amp;'), pkg['engines']['vscode'])
vsix = os.path.join(D, 'ai-switchboard-%s.vsix' % ver)
with zipfile.ZipFile(vsix, 'w', zipfile.ZIP_DEFLATED) as z:
    z.writestr('[Content_Types].xml', types); z.writestr('extension.vsixmanifest', vm)
    for rel in files: z.write(os.path.join(V, rel), 'extension/' + rename.get(rel, rel))
cfiles = []
for r, _, fs in os.walk(C):
    for f in fs: cfiles.append(os.path.relpath(os.path.join(r, f), C).replace(os.sep, '/'))
cfiles.sort()
with zipfile.ZipFile(os.path.join(D, 'switchboard-bridge.zip'), 'w', zipfile.ZIP_DEFLATED) as z:
    for rel in cfiles: z.write(os.path.join(C, rel), 'switchboard-bridge/' + rel)
setup = open(os.path.join(ROOT, 'docs', 'SETUP-hinglish.txt'), encoding='utf-8').read().replace('{VER}', ver).replace('{CVER}', cver)
with zipfile.ZipFile(os.path.join(D, 'AI-Switchboard-all-in-one.zip'), 'w', zipfile.ZIP_DEFLATED) as z:
    z.write(vsix, 'AI-Switchboard/' + os.path.basename(vsix)); z.writestr('AI-Switchboard/SETUP.txt', setup)
    for rel in cfiles: z.write(os.path.join(C, rel), 'AI-Switchboard/chrome-extension/' + rel)
print('built', ver, '(chrome', cver + ')', len(files), 'vsix files,', len(cfiles), 'chrome files')
