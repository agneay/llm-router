# Creates an "LLM Router" shortcut on your desktop that runs start.ps1.
# Run once:  powershell -ExecutionPolicy Bypass -File .\create-shortcut.ps1

$desktop = [Environment]::GetFolderPath('Desktop')
$shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $desktop 'LLM Router.lnk'))
$shortcut.TargetPath = (Get-Command powershell.exe).Source
$shortcut.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$PSScriptRoot\start.ps1`""
$shortcut.WorkingDirectory = $PSScriptRoot
$shortcut.IconLocation = "$PSScriptRoot\public\app.ico,0"
$shortcut.Description = 'Start LLM Router and open the chat'
$shortcut.WindowStyle = 7
$shortcut.Save()
Write-Host "Created: $desktop\LLM Router.lnk"
