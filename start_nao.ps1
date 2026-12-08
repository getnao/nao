[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
Write-Host '正在检查 nao 本地启动环境…'

# 将脚本目录固定为仓库根目录，便于从任意位置启动服务。
$repoRoot = $PSScriptRoot
$envPath = Join-Path $repoRoot '.env'
$stateRoot = Join-Path $env:LOCALAPPDATA 'nao-local'
$logRoot = Join-Path $stateRoot 'logs'
$frontendPortPath = Join-Path $stateRoot 'frontend.port'
$nodeRoot = Join-Path $env:LOCALAPPDATA 'nvm\v22.23.4'
$nodeExe = Join-Path $nodeRoot 'node.exe'
$bunCommand = Get-Command -Name bun -ErrorAction SilentlyContinue

# 确认源码运行所需的 Node 版本、Bun 和依赖目录都已准备好。
if (-not (Test-Path -LiteralPath $nodeExe)) {
    throw '未找到 Node.js 22.23.4，请先运行 nvm install 22.23.4。'
}

$nodeVersion = (& $nodeExe --version).Trim()
if ($nodeVersion -ne 'v22.23.4') {
    throw "Node.js 版本不匹配：需要 v22.23.4，当前为 $nodeVersion。"
}

# 让 Bun 调用的 Node 子进程也使用仓库锁定的版本，并按开发模式运行。
$env:PATH = "$nodeRoot;$env:PATH"
Set-Item -Path 'Env:NODE_ENV' -Value 'development'

if (-not $bunCommand) {
    throw '未找到 Bun，请先安装 Bun 1.3 或更新版本。'
}

$bunExe = $bunCommand.Source
Write-Host 'Node.js 与 Bun 已就绪。'
if (-not (Test-Path -LiteralPath (Join-Path $repoRoot 'node_modules'))) {
    # 使用 Bun 锁文件安装依赖，并避免改写项目清单或锁文件。
    Write-Host '正在安装项目依赖，这可能需要几分钟…'
    Push-Location -LiteralPath $repoRoot
    try {
        & $bunExe install --no-save --ignore-scripts
        if ($LASTEXITCODE -ne 0) {
            throw '依赖安装失败，请检查网络后重新运行启动脚本。'
        }
    }
    finally {
        Pop-Location
    }
}

# 首次启动时生成本机 SQLite 配置和随机认证密钥；已存在的配置不会被覆盖。
if (-not (Test-Path -LiteralPath $envPath)) {
    Write-Host '首次启动，正在生成本地配置…'
    $authSecret = [Convert]::ToBase64String([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
    $projectPath = (Join-Path $repoRoot 'example').Replace('\', '/')
    $envLines = @(
        'DB_URI=sqlite:./db.sqlite'
        'SERVER_PORT=5005'
        "BETTER_AUTH_SECRET=$authSecret"
        'BETTER_AUTH_URL=http://localhost:3000'
        "NAO_DEFAULT_PROJECT_PATH=$projectPath"
        'OPENAI_API_KEY='
        'ANTHROPIC_API_KEY='
    )
    [System.IO.File]::WriteAllLines($envPath, $envLines, [System.Text.UTF8Encoding]::new($false))
    Write-Host '已生成本地 SQLite 配置和认证密钥。'
}

# 将根目录 .env 注入子进程，因为前后端从各自的工作目录启动。
foreach ($line in [System.IO.File]::ReadAllLines($envPath)) {
    if ([string]::IsNullOrWhiteSpace($line) -or $line.TrimStart().StartsWith('#')) {
        continue
    }

    $separator = $line.IndexOf('=')
    if ($separator -le 0) {
        continue
    }

    $name = $line.Substring(0, $separator).Trim()
    $value = $line.Substring($separator + 1).Trim()
    if ($value.Length -ge 2 -and (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'")))) {
        $value = $value.Substring(1, $value.Length - 2)
    }

    Set-Item -Path "Env:$name" -Value $value
}

if (-not $env:BETTER_AUTH_SECRET) {
    throw '.env 中缺少 BETTER_AUTH_SECRET。'
}

New-Item -ItemType Directory -Path $logRoot -Force | Out-Null

# 为 SQLite CLI 补齐原生绑定；首次启动时才同步数据库表结构。
$sqliteBinding = Join-Path $repoRoot 'node_modules\better-sqlite3\build\Release\better_sqlite3.node'
if (-not (Test-Path -LiteralPath $sqliteBinding)) {
    Write-Host '正在准备 SQLite 原生驱动…'
    $npmCli = Join-Path $nodeRoot 'node_modules\npm\bin\npm-cli.js'
    Set-Item -Path 'Env:npm_config_engine_strict' -Value 'false'
    & $nodeExe $npmCli rebuild better-sqlite3
    if ($LASTEXITCODE -ne 0) {
        throw 'SQLite 原生驱动构建失败，请检查 Node.js 和网络配置。'
    }
}

$needsSchemaPush = $true
$dbUri = if ($env:DB_URI) { $env:DB_URI } else { 'sqlite:./db.sqlite' }
if ($dbUri.StartsWith('sqlite:')) {
    $backendRoot = Join-Path $repoRoot 'apps\backend'
    $databasePath = $dbUri.Substring('sqlite:'.Length)
    if (-not [System.IO.Path]::IsPathRooted($databasePath)) {
        $databasePath = [System.IO.Path]::GetFullPath($databasePath, $backendRoot)
    }

    if (Test-Path -LiteralPath $databasePath) {
        $schemaProbe = 'const Database = require("better-sqlite3"); const db = new Database(process.argv[1], { readonly: true }); const row = db.prepare("SELECT 1 FROM sqlite_master WHERE type = ? AND name = ?").get("table", "cloud_billing_policy"); db.close(); console.log(row ? "ready" : "missing");'
        # 从 backend 目录运行检查，使 Node.js 能按项目依赖规则解析 SQLite 驱动。
        Push-Location -LiteralPath $backendRoot
        try {
            $schemaStatus = (& $nodeExe -e $schemaProbe $databasePath | Out-String).Trim()
            $schemaProbeExitCode = $LASTEXITCODE
        }
        finally {
            Pop-Location
        }

        if ($schemaProbeExitCode -eq 0 -and $schemaStatus -eq 'ready') {
            $needsSchemaPush = $false
        }
    }
}

if ($needsSchemaPush) {
    Write-Host '正在初始化本地数据库结构…'
    Push-Location -LiteralPath (Join-Path $repoRoot 'apps\backend')
    try {
        & $bunExe run db:push
        if ($LASTEXITCODE -ne 0) {
            throw 'SQLite 数据库初始化失败，请检查 backend 日志和 .env 配置。'
        }
    }
    finally {
        Pop-Location
    }
}

function Test-LocalEndpoint {
    param([Parameter(Mandatory)][string]$Url)

    $uri = [System.Uri]$Url
    foreach ($address in @('127.0.0.1', '::1')) {
        $client = $null
        try {
            $client = [System.Net.Sockets.TcpClient]::new()
            $connection = $client.ConnectAsync($address, $uri.Port)
            if ($connection.Wait(1000) -and $client.Connected) {
                return $true
            }
        }
        catch {
            # 某些服务只监听 IPv4 或 IPv6；继续尝试另一个回环地址。
        }
        finally {
            if ($client) {
                $client.Dispose()
            }
        }
    }

    return $false
}

function Wait-LocalEndpoint {
    param(
        [Parameter(Mandatory)][string]$Url,
        [Parameter(Mandatory)][int]$TimeoutSeconds
    )

    $deadline = [DateTimeOffset]::UtcNow.AddSeconds($TimeoutSeconds)
    while ([DateTimeOffset]::UtcNow -lt $deadline) {
        if (Test-LocalEndpoint -Url $Url) {
            return $true
        }

        Start-Sleep -Seconds 2
    }

    return $false
}

$backendUrl = 'http://localhost:5005/'
$frontendPort = 3000
$frontendReady = $false

# 复用本脚本上次使用的前端端口；若端口被其他程序占用，则顺延到下一个空闲端口。
if (Test-Path -LiteralPath $frontendPortPath) {
    $savedPortText = (Get-Content -LiteralPath $frontendPortPath -Raw).Trim()
    $savedPort = 0
    if ([int]::TryParse($savedPortText, [ref]$savedPort) -and $savedPort -ge 3000 -and $savedPort -le 3999) {
        $savedFrontendUrl = "http://localhost:$savedPort/"
        if (Test-LocalEndpoint -Url $savedFrontendUrl) {
            $frontendPort = $savedPort
            $frontendReady = $true
        }
        else {
            $savedPortIsBusy = @(Get-NetTCPConnection -State Listen -LocalPort $savedPort -ErrorAction SilentlyContinue).Count -gt 0
            if (-not $savedPortIsBusy) {
                $frontendPort = $savedPort
            }
        }
    }
}

if (-not $frontendReady) {
    $usedPorts = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | ForEach-Object { [int]$_.LocalPort } | Sort-Object -Unique)
    while ($usedPorts -contains $frontendPort) {
        $frontendPort++
    }
}

$frontendUrl = "http://localhost:$frontendPort/"
$authPublicUrl = "http://localhost:$frontendPort"

# 认证服务公开地址必须与浏览器中的前端来源一致，否则注册会报 Invalid origin。
Set-Item -Path 'Env:BETTER_AUTH_URL' -Value $authPublicUrl
$updatedEnvLines = [System.Collections.Generic.List[string]]::new()
$authUrlFound = $false
foreach ($line in [System.IO.File]::ReadAllLines($envPath)) {
    if ($line.StartsWith('BETTER_AUTH_URL=')) {
        $updatedEnvLines.Add("BETTER_AUTH_URL=$authPublicUrl")
        $authUrlFound = $true
    }
    else {
        $updatedEnvLines.Add($line)
    }
}

if (-not $authUrlFound) {
    $updatedEnvLines.Add("BETTER_AUTH_URL=$authPublicUrl")
}

[System.IO.File]::WriteAllLines($envPath, $updatedEnvLines, [System.Text.UTF8Encoding]::new($false))

$backendProcess = $null
$frontendProcess = $null
$fastapiProcess = $null

# 启动数据库连接校验依赖的 FastAPI 服务，并确保它使用与后端相同的环境变量。
$fastapiPort = 8005
if ($env:FASTAPI_PORT) {
    $parsedFastapiPort = 0
    if (-not [int]::TryParse($env:FASTAPI_PORT, [ref]$parsedFastapiPort) -or $parsedFastapiPort -lt 1 -or $parsedFastapiPort -gt 65535) {
        throw "FASTAPI_PORT 配置无效：$env:FASTAPI_PORT"
    }
    $fastapiPort = $parsedFastapiPort
}

$fastapiUrl = "http://127.0.0.1:$fastapiPort/openapi.json"
$fastapiLogOut = Join-Path $logRoot 'fastapi.out.log'
$fastapiLogErr = Join-Path $logRoot 'fastapi.err.log'
$fastapiReady = $false
try {
    $fastapiResponse = Invoke-WebRequest -Uri $fastapiUrl -TimeoutSec 3 -UseBasicParsing -ErrorAction Stop
    $fastapiReady = $fastapiResponse.StatusCode -eq 200
}
catch {
    $fastapiReady = $false
}

if (-not $fastapiReady) {
    $uvCommand = Get-Command -Name uv -ErrorAction SilentlyContinue
    if (-not $uvCommand) {
        throw '未找到 uv，无法启动数据库连接校验服务。请先安装 uv 后重新运行启动脚本。'
    }

    Write-Host '正在启动数据库连接校验服务…'
    $fastapiProcess = Start-Process -FilePath $uvCommand.Source `
        -ArgumentList @('run', '--project', '.', '--no-dev', '--extra', 'mysql', '../apps/backend/fastapi/main.py', '--reload') `
        -WorkingDirectory (Join-Path $repoRoot 'cli') `
        -RedirectStandardOutput $fastapiLogOut `
        -RedirectStandardError $fastapiLogErr `
        -WindowStyle Hidden `
        -PassThru

    $fastapiDeadline = [DateTimeOffset]::UtcNow.AddSeconds(180)
    while ([DateTimeOffset]::UtcNow -lt $fastapiDeadline) {
        if ($fastapiProcess.HasExited) {
            break
        }

        try {
            $fastapiResponse = Invoke-WebRequest -Uri $fastapiUrl -TimeoutSec 3 -UseBasicParsing -ErrorAction Stop
            if ($fastapiResponse.StatusCode -eq 200) {
                $fastapiReady = $true
                break
            }
        }
        catch {
            # uv 首次创建 Python 环境时需要时间；服务就绪前继续检查。
        }
        Start-Sleep -Seconds 2
    }

    if (-not $fastapiReady) {
        throw "数据库连接校验服务未能启动（退出码：$($fastapiProcess.ExitCode)），日志位置：$fastapiLogOut、$fastapiLogErr"
    }
}
else {
    Write-Host "复用已运行的数据库连接校验服务：http://localhost:$fastapiPort"
}

# 后端、数据库连接校验服务和前端分开启动，便于分别查看运行日志。
if (-not (Test-LocalEndpoint -Url $backendUrl)) {
    Write-Host '正在启动后端服务…'
    $backendProcess = Start-Process -FilePath $bunExe `
        -ArgumentList @('--watch', 'src/index.ts') `
        -WorkingDirectory (Join-Path $repoRoot 'apps\backend') `
        -RedirectStandardOutput (Join-Path $logRoot 'backend.out.log') `
        -RedirectStandardError (Join-Path $logRoot 'backend.err.log') `
        -WindowStyle Hidden `
        -PassThru

    if (-not (Wait-LocalEndpoint -Url $backendUrl -TimeoutSeconds 90)) {
        if ($backendProcess -and -not $backendProcess.HasExited) {
            Stop-Process -Id $backendProcess.Id -Force -ErrorAction SilentlyContinue
        }

        throw "后端未能在 90 秒内就绪，日志位置：$logRoot"
    }
}
else {
    Write-Host "复用已运行的后端：$backendUrl"
}

if (-not $frontendReady) {
    Write-Host "正在启动前端服务：$frontendUrl"
    $frontendProcess = Start-Process -FilePath $bunExe `
        -ArgumentList @('run', 'dev', '--', '--port', "$frontendPort") `
        -WorkingDirectory (Join-Path $repoRoot 'apps\frontend') `
        -RedirectStandardOutput (Join-Path $logRoot 'frontend.out.log') `
        -RedirectStandardError (Join-Path $logRoot 'frontend.err.log') `
        -WindowStyle Hidden `
        -PassThru

    if (-not (Wait-LocalEndpoint -Url $frontendUrl -TimeoutSeconds 90)) {
        if ($frontendProcess -and -not $frontendProcess.HasExited) {
            Stop-Process -Id $frontendProcess.Id -Force -ErrorAction SilentlyContinue
        }

        throw "前端未能在 90 秒内就绪，日志位置：$logRoot"
    }
}
else {
    Write-Host "复用已运行的前端：$frontendUrl"
}

[System.IO.File]::WriteAllText($frontendPortPath, "$frontendPort", [System.Text.UTF8Encoding]::new($false))

Write-Host "nao 前端已就绪：$frontendUrl"
Write-Host "nao 后端已就绪：$backendUrl"
Write-Host "nao 数据库连接校验服务已就绪：http://localhost:$fastapiPort"
Write-Host "运行日志：$logRoot"
if (-not $env:OPENAI_API_KEY -and -not $env:ANTHROPIC_API_KEY) {
    Write-Host '尚未配置 LLM API Key；网页可访问，AI 查询需先配置模型。'
}
