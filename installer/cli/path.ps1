param([ValidateSet('Install','Uninstall')][string]$Action, [Parameter(Mandatory)][string]$Bin)
$ErrorActionPreference = 'Stop'
$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
try {
    $path = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
    $kind = if ($path) { $key.GetValueKind('Path') } else { [Microsoft.Win32.RegistryValueKind]::ExpandString }
    $entries = @($path.Split(';') | Where-Object { $_.Trim().Trim('"').TrimEnd('\') -ne $Bin })
    if ($Action -eq 'Install') {
        if (-not $path) { $entries = @() }
        $entries += $Bin
    }
    $updated = $entries -join ';'
    if ($updated -cne $path) { $key.SetValue('Path', $updated, $kind) }
} finally {
    $key.Dispose()
}
