$ErrorActionPreference = 'Stop'

$root = $PSScriptRoot
$server = 'http://47.108.158.118/game1'
$tokenFile = Join-Path $root '.agents\deploy-token.txt'

if (-not (Test-Path -LiteralPath $tokenFile)) {
  throw "缺少部署令牌: $tokenFile"
}

$token = (Get-Content -LiteralPath $tokenFile -Raw).Trim()
if ($token.Length -lt 32) {
  throw '部署令牌无效'
}

Write-Host ''
Write-Host '== 曲率启动 一键更新 ==' -ForegroundColor Cyan
Write-Host '[1/3] 构建单文件版本...'
Push-Location $root
try {
  & npm.cmd run build:single
  if ($LASTEXITCODE -ne 0) {
    throw '构建失败'
  }
} finally {
  Pop-Location
}

$index = Join-Path $root 'release\index.html'
$serverFile = Join-Path $root 'server\lan-server.mjs'
if (-not (Test-Path -LiteralPath $index)) {
  throw "构建产物不存在: $index"
}
if (-not (Test-Path -LiteralPath $serverFile)) {
  throw "服务端脚本不存在: $serverFile"
}

$stage = Join-Path $root '.agents\deploy-stage'
if (Test-Path -LiteralPath $stage) {
  Remove-Item -LiteralPath $stage -Recurse -Force
}
New-Item -ItemType Directory -Path (Join-Path $stage 'release') -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $stage 'server') -Force | Out-Null
Copy-Item -LiteralPath $index -Destination (Join-Path $stage 'release\index.html') -Force
Copy-Item -LiteralPath $serverFile -Destination (Join-Path $stage 'server\lan-server.mjs') -Force

$tar = Join-Path $root '.agents\curvature-deploy.tar.gz'
if (Test-Path -LiteralPath $tar) {
  Remove-Item -LiteralPath $tar -Force
}
& tar.exe -czf $tar -C $stage .
if ($LASTEXITCODE -ne 0) {
  throw '打包失败'
}

Write-Host '[2/3] 上传并重启服务...'
$response = & curl.exe -sS --max-time 120 -X POST -H "X-Deploy-Token: $token" --data-binary "@$tar" "$server/api/deploy" 2>&1
$curlExit = $LASTEXITCODE
if ($curlExit -ne 0 -and $curlExit -ne 52) {
  throw "上传失败 (curl $curlExit): $response"
}
Write-Host "服务器返回: $response"

Write-Host '[3/3] 等待服务重启...'
$ok = $false
for ($i = 0; $i -lt 8; $i++) {
  Start-Sleep -Seconds 1
  $code = & curl.exe -s -o NUL -w "%{http_code}" --max-time 8 "$server/"
  if ($code -eq '200') {
    $ok = $true
    break
  }
}
if (-not $ok) {
  throw '服务没有恢复, 请到 ECS 控制台查看 curvature.service'
}

Write-Host ''
Write-Host '更新完成' -ForegroundColor Green
Write-Host "地址: $server"
Write-Host ''

