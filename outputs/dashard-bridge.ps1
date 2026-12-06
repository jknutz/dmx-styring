# Bro mellem DMX-styring og Nicolaudie/ADJ DasHard2006.dll (MyDMX 2.0)
# Læser linjer fra stdin:  "F <base64 512 bytes>"  = send DMX,  "Q" = afslut
param([Parameter(Mandatory = $true)][string]$DllPath)

$ErrorActionPreference = 'Stop'
$escaped = $DllPath.Replace('\', '\\')
try {
  Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class DasHard {
  [DllImport("$escaped")]
  public static extern int DasUsbCommand(int command, int param, byte[] bloc);
}
"@
} catch {
  [Console]::Out.WriteLine("ERR Kunne ikke indlæse DLL: $($_.Exception.Message)")
  exit 1
}

$DHC_OPEN = 1; $DHC_CLOSE = 2; $DHC_DMXOUT = 4; $DHC_INIT = 9; $DHC_EXIT = 10; $DHC_DMX2ENABLE = 12

try {
  $ver = [DasHard]::DasUsbCommand($DHC_INIT, 0, $null)
  $open = [DasHard]::DasUsbCommand($DHC_OPEN, 0, $null)
} catch {
  [Console]::Out.WriteLine("ERR DLL-kald fejlede (forkert 32/64-bit?): $($_.Exception.Message)")
  exit 1
}
if ($open -lt 0) {
  [Console]::Out.WriteLine("ERR Interface ikke fundet (kode $open). Luk MyDMX, tag donglen ud og sæt den i igen (MyDMX holder fast i den, selv efter den er lukket).")
  exit 1
}
[Console]::Out.WriteLine("OK dll=$ver open=$open")
[Console]::Out.Flush()

$lastErr = 0
$errCount = 0
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line -or $line -eq 'Q') { break }
  if ($line.StartsWith('F ')) {
    $bytes = [Convert]::FromBase64String($line.Substring(2))
    $r = [DasHard]::DasUsbCommand($DHC_DMXOUT, 512, $bytes)
    if ($r -lt 0 -and $r -ne $lastErr) { [Console]::Error.WriteLine("DMXOUT fejl $r") }
    $lastErr = $r
    # Donglen er taget ud: stop, så DMX-styring kan forbinde igen, når den sættes i
    if ($r -lt 0) { $errCount++ } else { $errCount = 0 }
    if ($errCount -ge 40) { [Console]::Error.WriteLine("Donglen svarer ikke (fejl $r)"); break }
  }
}
[DasHard]::DasUsbCommand($DHC_CLOSE, 0, $null) | Out-Null
[DasHard]::DasUsbCommand($DHC_EXIT, 0, $null) | Out-Null
