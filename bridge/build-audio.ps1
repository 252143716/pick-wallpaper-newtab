$ErrorActionPreference='Stop'
$fx="$env:windir\Microsoft.NET\Framework64\v4.0.30319"
$winmd="$env:windir\System32\WinMetadata"
$runtime=Get-ChildItem "$env:windir\Microsoft.NET\assembly\GAC_MSIL\System.Runtime" -Filter System.Runtime.dll -Recurse | Select-Object -First 1 -ExpandProperty FullName
Push-Location -LiteralPath $PSScriptRoot
try {
 & "$fx\csc.exe" /nologo /target:exe /optimize+ /out:PickSpectrum.exe /define:MEDIA "/r:$runtime" "/r:$fx\System.Runtime.WindowsRuntime.dll" "/r:$fx\System.Web.Extensions.dll" "/r:$winmd\Windows.Media.winmd" "/r:$winmd\Windows.Foundation.winmd" "/r:$winmd\Windows.Storage.winmd" Spectrum.cs MediaInfo.cs
 if($LASTEXITCODE){throw 'build failed'}
} finally { Pop-Location }
