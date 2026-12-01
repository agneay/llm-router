# Starts everything LLM Router needs, then opens the chat in your browser.
# Safe to run twice: anything already running is reused.
#   - Ollama (local models)
#   - the Node backend (in a minimized window; close that window to stop it)

$ErrorActionPreference = 'Stop'
Set-Location -Path $PSScriptRoot

function Show-Error($message) {
    Add-Type -AssemblyName PresentationFramework
    [System.Windows.MessageBox]::Show($message, 'LLM Router', 'OK', 'Error') | Out-Null
    exit 1
}

# Checks use 127.0.0.1: on some Windows setups "localhost" tries IPv6 first and adds ~2s per request.
function Test-Url($url) {
    try { Invoke-RestMethod -Uri $url -TimeoutSec 6 | Out-Null; return $true } catch { return $false }
}

# Port from .env (default 3000)
$port = 3000
if (Test-Path .env) {
    $line = Select-String -Path .env -Pattern '^\s*PORT\s*=\s*(\d+)' | Select-Object -First 1
    if ($line) { $port = [int]$line.Matches[0].Groups[1].Value }
} elseif (Test-Path .env.example) {
    Copy-Item .env.example .env
}
$appUrl = "http://localhost:$port"
$checkUrl = "http://127.0.0.1:$port"

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Show-Error "Node.js was not found. Install it from https://nodejs.org and try again."
}
if (-not (Test-Path node_modules)) {
    Start-Process -FilePath npm.cmd -ArgumentList 'install' -Wait -WindowStyle Minimized
}

# 1. Ollama
if (-not (Test-Url 'http://127.0.0.1:11434/api/tags')) {
    $ollama = Get-Command ollama -ErrorAction SilentlyContinue
    if ($ollama) {
        Start-Process -FilePath $ollama.Source -ArgumentList 'serve' -WindowStyle Hidden
    }
    # If Ollama is missing, the app still works with the cloud model only.
}

# 2. Backend
if (-not (Test-Url "$checkUrl/api/status")) {
    Start-Process -FilePath 'cmd.exe' `
        -ArgumentList '/k', "title LLM Router server (close this window to stop) && node server.js" `
        -WorkingDirectory $PSScriptRoot -WindowStyle Minimized

    $ready = $false
    $deadline = (Get-Date).AddSeconds(30)
    while ((Get-Date) -lt $deadline) {
        Start-Sleep -Milliseconds 500
        if (Test-Url "$checkUrl/api/status") { $ready = $true; break }
    }
    if (-not $ready) {
        Show-Error "The LLM Router server did not start. Open the minimized 'LLM Router server' window to see the error."
    }
}

# 3. Browser
Start-Process $appUrl
