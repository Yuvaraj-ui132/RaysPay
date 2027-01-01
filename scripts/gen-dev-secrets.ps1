$ErrorActionPreference = 'Stop'

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RootDir = Split-Path -Parent $ScriptDir
$EnvFile = Join-Path $RootDir '.env'

function New-RandomHex([int]$ByteCount) {
    $bytes = New-Object byte[] $ByteCount
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $rng.GetBytes($bytes)
    } finally {
        $rng.Dispose()
    }
    return ([System.BitConverter]::ToString($bytes) -replace '-', '').ToLowerInvariant()
}

$jwtSecret = New-RandomHex 32
$auditSecret = New-RandomHex 32
while ($auditSecret -eq $jwtSecret) {
    $auditSecret = New-RandomHex 32
}
$dbPassword = New-RandomHex 24
$ledgerMigratorPassword = New-RandomHex 24
$ledgerAppPassword = New-RandomHex 24
while ($ledgerAppPassword -eq $ledgerMigratorPassword) {
    $ledgerAppPassword = New-RandomHex 24
}
$paymentsDbPassword = New-RandomHex 24
$paymentsAdminToken = New-RandomHex 32
$paymentsProcessorSecret = New-RandomHex 32
while ($paymentsProcessorSecret -eq $jwtSecret -or $paymentsProcessorSecret -eq $auditSecret) {
    $paymentsProcessorSecret = New-RandomHex 32
}
$simulatorSharedSecret = New-RandomHex 32
while ($simulatorSharedSecret -eq $jwtSecret -or $simulatorSharedSecret -eq $auditSecret -or $simulatorSharedSecret -eq $paymentsProcessorSecret) {
    $simulatorSharedSecret = New-RandomHex 32
}
$checkoutInternalSecret = New-RandomHex 32
while ($checkoutInternalSecret -eq $jwtSecret -or $checkoutInternalSecret -eq $auditSecret -or $checkoutInternalSecret -eq $paymentsProcessorSecret -or $checkoutInternalSecret -eq $simulatorSharedSecret) {
    $checkoutInternalSecret = New-RandomHex 32
}
function New-RandomBase64([int]$ByteCount) {
    $bytes = New-Object byte[] $ByteCount
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $rng.GetBytes($bytes)
    } finally {
        $rng.Dispose()
    }
    return [System.Convert]::ToBase64String($bytes)
}

function Test-ValidBase64Bytes([string]$Value, [int]$ExpectedLength) {
    if ([string]::IsNullOrWhiteSpace($Value)) { return $false }
    try {
        return ([System.Convert]::FromBase64String($Value.Trim())).Length -eq $ExpectedLength
    } catch {
        return $false
    }
}

$preservedOutgoingSecretsKey = $false
$outgoingSecretsKey = $null
if (Test-Path $EnvFile) {
    $matchLine = Get-Content $EnvFile | Where-Object { $_ -match '^OUTGOING_SECRETS_KEY=' } | Select-Object -First 1
    if ($matchLine) {
        $candidate = ($matchLine -split '=', 2)[1].Trim()
        if (Test-ValidBase64Bytes $candidate 32) {
            $outgoingSecretsKey = $candidate
            $preservedOutgoingSecretsKey = $true
        }
    }
}
if (-not $outgoingSecretsKey) {
    $outgoingSecretsKey = New-RandomBase64 32
}

$hookmendAdminToken = New-RandomHex 32
$outgoingSigningSecret = New-RandomHex 32
$rayspayIngestSecret = New-RandomHex 32
$receiverAdminToken = New-RandomHex 32

$content = @"
RAYSPAY_MODE=test
NODE_ENV=development

LEDGER_PORT=8081
LEDGER_BASE_URL=http://127.0.0.1:8081
POSTGRES_DB=rayspay_ledger_test
POSTGRES_USER=rayspay_ledger
POSTGRES_PASSWORD=$dbPassword
LEDGER_MIGRATOR_USER=ledgerguard_migrator
LEDGER_MIGRATOR_PASSWORD=$ledgerMigratorPassword
LEDGER_APP_USER=ledgerguard_app
LEDGER_APP_PASSWORD=$ledgerAppPassword

JWT_SECRET=$jwtSecret
AUDIT_HMAC_SECRET=$auditSecret
LEDGERGUARD_SECURITY_JWT_ISSUER=ledgerguard

PAYMENTS_PORT=8080
PAYMENTS_DB=rayspay_payments_test
PAYMENTS_DB_USER=rayspay_payments
PAYMENTS_DB_PASSWORD=$paymentsDbPassword
PAYMENTS_ADMIN_TOKEN=$paymentsAdminToken
PAYMENTS_PROCESSOR_SECRET=$paymentsProcessorSecret
PAYMENTS_AUTH_SIGNUP_ENABLED=true
# Safe only while port 8080 stays private (bound to 127.0.0.1 / internal network).
PAYMENTS_TRUST_PROXY_HOPS=1
LEDGER_JWT_ISSUER=ledgerguard

SIMULATOR_SHARED_SECRET=$simulatorSharedSecret
SIMULATOR_SEED=rayspay-default-seed

CHECKOUT_PORT=3002
CHECKOUT_BASE_URL=http://127.0.0.1:3002
CHECKOUT_INTERNAL_SECRET=$checkoutInternalSecret

HOOKMEND_ADMIN_TOKEN=$hookmendAdminToken
OUTGOING_SIGNING_SECRET=$outgoingSigningSecret
# Required by Hookmend to encrypt per-merchant outgoing signing secrets (AES-256-GCM).
# Losing or changing this key breaks decryption of secrets already stored in MongoDB.
OUTGOING_SECRETS_KEY=$outgoingSecretsKey
RAYSPAY_INGEST_SECRET=$rayspayIngestSecret
RECEIVER_ADMIN_TOKEN=$receiverAdminToken
MERCHANT_RECEIVER_PORT=4001
"@

# Write LF-normalized UTF-8 without BOM so Docker Compose parses cleanly
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($EnvFile, ($content -replace "`r`n", "`n"), $utf8NoBom)

Write-Host "Generated $EnvFile with fresh random development secrets."
if ($preservedOutgoingSecretsKey) {
    Write-Host "Preserved existing OUTGOING_SECRETS_KEY from $EnvFile (required for existing Hookmend MongoDB volumes)."
} else {
    Write-Host "WARNING: Generated a new OUTGOING_SECRETS_KEY. If you have an existing Hookmend MongoDB volume with stored outgoing secrets, run 'docker compose --env-file .env -f infra/docker-compose.yml down -v' first."
}
