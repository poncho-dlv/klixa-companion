# Compile le peripherique « Klixa Camera » (native/klixa-camera) en 64 bits et le depose la ou
# electron-builder le prend. Utilise le Visual Studio (ou les Build Tools) installe le plus recent.
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$native = Join-Path $root 'native\klixa-camera'
$solutionDir = (Join-Path $native 'out') + '\'
$target = Join-Path $native 'dist\klixa-camera.dll'

$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
if (-not (Test-Path $vswhere)) { throw 'Visual Studio ou ses Build Tools (C++) sont introuvables.' }
$component = 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64'
$install = & $vswhere -latest -products * -requires $component -property installationPath
if (-not $install) { throw 'Le composant C++ de Visual Studio est introuvable.' }
$msbuild = Join-Path $install 'MSBuild\Current\Bin\MSBuild.exe'

# Jeu d'outils par defaut de cette version : le projet demande celui de 2019, absent des versions suivantes.
$propsDir = Get-ChildItem (Join-Path $install 'MSBuild\Microsoft\VC') -Directory | Sort-Object Name | Select-Object -Last 1
$toolset = Get-ChildItem (Join-Path $propsDir.FullName 'Platforms\x64\PlatformToolsets') -Directory |
  Where-Object { $_.Name -match '^v\d+$' } | Sort-Object Name | Select-Object -Last 1
if (-not $toolset) { throw 'Aucun jeu d''outils C++ 64 bits.' }

$project = Join-Path $native 'src\softcam\softcam_vs2019.vcxproj'
# La copie d'origine de softcam (dossier dist de la solution) ne sert pas ici.
& $msbuild $project /nologo /m /v:minimal /t:Rebuild /p:Configuration=Release /p:Platform=x64 /p:PostBuildEventUseInBuild=false "/p:PlatformToolset=$($toolset.Name)" "/p:SolutionDir=$($solutionDir -replace '\\', '/')"
if ($LASTEXITCODE -ne 0) { throw "Compilation de Klixa Camera en echec ($LASTEXITCODE)." }

$built = Join-Path $solutionDir 'x64\Release\softcam.dll'
# Le composant Visual C++ de Microsoft n'est pas present sur tous les PC : la DLL ne doit pas en dependre.
$content = [Text.Encoding]::ASCII.GetString([IO.File]::ReadAllBytes($built))
if ($content -match '(?i)(vcruntime|msvcp)\d+[^\0]*\.dll') { throw "La DLL depend de $($Matches[0])." }

New-Item -ItemType Directory -Force (Split-Path -Parent $target) | Out-Null
Copy-Item $built $target -Force
Write-Output "Klixa Camera : $target ($($toolset.Name), $((Get-Item $target).Length) octets)"
