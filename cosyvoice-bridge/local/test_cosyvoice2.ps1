$ErrorActionPreference = 'Stop'

$tokens = $null
$errors = $null
$launcher = Join-Path $PSScriptRoot 'cosyvoice2.ps1'
$ast = [System.Management.Automation.Language.Parser]::ParseFile($launcher, [ref]$tokens, [ref]$errors)
if ($errors) {
    throw ($errors -join "`n")
}

# Execute the real forwarding code up to the WSL process boundary.
$processBoundary = $ast.EndBlock.Statements | Where-Object {
    $_ -is [System.Management.Automation.Language.AssignmentStatementAst] -and
    $_.Left.Extent.Text -eq '$linuxArguments'
}
if (-not $processBoundary) {
    throw 'Cannot locate the launcher process boundary.'
}
$prefix = $ast.Extent.Text.Substring(0, $processBoundary.Extent.StartOffset)
$forward = [scriptblock]::Create($prefix + "`n" + '$forwarded')

Push-Location (Join-Path $PSScriptRoot '..')
try {
    $root = (Get-Location).Path
    $linuxRoot = '/mnt/' + $root.Substring(0, 1).ToLowerInvariant() + '/' + ($root.Substring(3) -replace '\\', '/')
    $actual = @(& $forward '--batch' 'outputs\audition test.json' "--batch=$root\outputs\second.json" `
        '--reference' '/home/user/ref.wav' '--output=E:\voice out.wav' '--text' 'It''s my schoolbag!')
    $expected = @('--batch', "$linuxRoot/outputs/audition test.json", "--batch=$linuxRoot/outputs/second.json",
        '--reference', '/home/user/ref.wav', '--output=/mnt/e/voice out.wav', '--text', 'It''s my schoolbag!')
    if ($actual.Count -ne $expected.Count) {
        throw 'The number of forwarded arguments changed.'
    }
    for ($index = 0; $index -lt $expected.Count; $index++) {
        if ($actual[$index] -cne $expected[$index]) {
            throw "Argument $index was '$($actual[$index])', expected '$($expected[$index])'."
        }
    }
} finally {
    Pop-Location
}

'PowerShell syntax and path forwarding OK'
