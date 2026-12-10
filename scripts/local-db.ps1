# Starts or stops this project's private PostgreSQL instance (port 5433, data in .local\pgdata).
# It is separate from any other PostgreSQL on this machine and needs no administrator password.
#   .\scripts\local-db.ps1 start
#   .\scripts\local-db.ps1 stop
#   .\scripts\local-db.ps1 status
param([ValidateSet('start', 'stop', 'status')][string]$Action = 'status')

$root = Split-Path -Parent $PSScriptRoot
$data = Join-Path $root '.local\pgdata'
$log = Join-Path $root '.local\postgres.log'
$pgCtl = 'C:\Program Files\PostgreSQL\16\bin\pg_ctl.exe'

if (-not (Test-Path $pgCtl)) { Write-Error "PostgreSQL 16 was not found at $pgCtl"; exit 1 }
if (-not (Test-Path $data)) { Write-Error "No database folder at $data. See RUNNING.md, 'Local database'."; exit 1 }

switch ($Action) {
    'start' { & $pgCtl -D $data -o '-p 5433 -c listen_addresses=localhost' -l $log start }
    'stop' { & $pgCtl -D $data stop }
    'status' { & $pgCtl -D $data status }
}
