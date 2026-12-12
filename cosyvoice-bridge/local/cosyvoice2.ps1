# Forward CLI arguments verbatim apart from path options.
$ErrorActionPreference = 'Stop'

function Convert-ToWslPath([string] $PathValue) {
    if ($PathValue.StartsWith('/')) {
        return $PathValue
    }
    if ($PathValue -match '^\\\\(?:wsl\$|wsl\.localhost)\\Ubuntu-22\.04(?:\\(.*))?$') {
        return '/' + ($Matches[1] -replace '\\', '/')
    }

    $absolutePath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($PathValue)
    if ($absolutePath -notmatch '^([a-zA-Z]):[\\/](.*)$') {
        throw "Expected a local Windows drive path or a WSL path: $PathValue"
    }
    $drive = $Matches[1].ToLowerInvariant()
    $tail = $Matches[2] -replace '\\', '/'
    return "/mnt/$drive/$tail"
}

function Quote-WindowsArgument([string] $Value) {
    # Windows PowerShell's native invocation can drop empty strings and embedded quotes.
    return '"' + ($Value -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1') + '"'
}

$forwarded = @($args)
for ($index = 0; $index -lt $forwarded.Count; $index++) {
    $argument = $forwarded[$index]
    if ($argument -cin @('--output', '--reference', '--batch')) {
        $index++
        if ($index -lt $forwarded.Count -and $forwarded[$index] -and $forwarded[$index] -notlike '--*') {
            $forwarded[$index] = Convert-ToWslPath $forwarded[$index]
        }
    } elseif ($argument -cmatch '^(--(?:output|reference|batch))=(.+)$') {
        $flag = $Matches[1]
        $forwarded[$index] = $flag + '=' + (Convert-ToWslPath $Matches[2])
    }
}

$linuxArguments = @((Convert-ToWslPath (Join-Path $PSScriptRoot 'cosyvoice2.sh'))) + $forwarded
$quotedLinuxArguments = ($linuxArguments | ForEach-Object { Quote-WindowsArgument $_ }) -join ' '
$startInfo = New-Object System.Diagnostics.ProcessStartInfo
$startInfo.FileName = (Get-Command wsl.exe -CommandType Application -TotalCount 1).Source
$startInfo.UseShellExecute = $false
$startInfo.Arguments = "-d Ubuntu-22.04 -- $quotedLinuxArguments"
$process = [System.Diagnostics.Process]::Start($startInfo)
try {
    $process.WaitForExit()
    exit $process.ExitCode
} finally {
    $process.Dispose()
}
