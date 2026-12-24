# Exports a competition from the old Access scoring system to JSON that TrophyBase can import.
# Opens the database read-only. Needs Microsoft Office or the Access Database Engine.
#
#   powershell -File access-export.ps1 C:\path\CompDat.accdb C:\path\competition.json
param(
    [Parameter(Mandatory)][string]$Database,
    [Parameter(Mandatory)][string]$Output
)
$ErrorActionPreference = 'Stop'

# Judges' names, passwords and licence details are left behind on purpose.
$tables = [ordered]@{
    tests     = 'Test Description Table', @('TestID', 'TestTime', 'TestDescription', 'TestStatus', 'TestWeight', 'TestRoundUp', 'TestInstructions')
    criteria  = 'Test Breakdown Table', @('TestID', 'BreakdownID', 'TestBreakdown', 'TestMaxMark')
    teams     = 'Team Description Table', @('TeamID', 'TeamGroupName', 'TeamStatus')
    results   = 'Test Result Table', @('TestID', 'TeamID', 'TestActualMark', 'TestPenalty', 'TestJudgeComment')
    trophies  = 'Trophy Description Table', @('TrophyID', 'TrophyDescription', 'TrophyOverall')
    sources   = 'Trophy Dependency Table', @('TrophyID', 'TestID')
    settings  = 'System Parameters Table', @('SysCompName', 'SysStartDate', 'SysEndDate', 'SysFootnote')
}

$engine = New-Object -ComObject DAO.DBEngine.120
$db = $engine.OpenDatabase((Resolve-Path -LiteralPath $Database).ProviderPath, $false, $true)
try {
    $export = [ordered]@{ format = 'trophybase.access/1' }
    foreach ($name in $tables.Keys) {
        $table, $fields = $tables[$name]
        $records = $db.OpenRecordset($table, 4)
        $rows = [System.Collections.ArrayList]::new()
        while (-not $records.EOF) {
            $row = [ordered]@{}
            foreach ($field in $fields) {
                $value = $records.Fields.Item($field).Value
                if ($value -is [DBNull]) { $value = $null }
                elseif ($value -is [DateTime]) { $value = $value.ToString('s') }
                elseif ($value -is [string]) { $value = $value.Trim() }
                $row[$field] = $value
            }
            [void]$rows.Add($row)
            $records.MoveNext()
        }
        $records.Close()
        $export[$name] = $rows
    }
}
finally { $db.Close() }

$json = $export | ConvertTo-Json -Depth 5 -Compress
[IO.File]::WriteAllText($Output, $json, [Text.UTF8Encoding]::new($false))
