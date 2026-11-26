# Agent Lookout's permission hook for Claude Code on Windows.
#
# Claude Code runs `ask-agent-lookout.sh` on permission requests; on Windows
# that script delegates here. This connects to Agent Lookout's per-user Windows
# named pipe (`\\.\pipe\agent-lookout-<hash>`, or `AGENT_LOOKOUT_ANSWER_SOCKET`),
# sends the request JSON from stdin, and prints Allow or Deny when the person
# answers on the dashboard or a permission rule matches. When Agent Lookout is
# not running, lets the request go, or anything goes wrong, it prints nothing
# and exits 0 so Claude Code prompts in the session as usual.
#
# It sends nothing anywhere else and changes nothing on this computer.

$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

# Only the two answers Agent Lookout gives, verbatim, are ever printed: nothing
# that adds a field (such as a permission rule or updatedInput) gets through.
$allowOutput = '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}'
$denyOutput = '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"deny","message":"The person denied this from Agent Lookout. It was their choice, not a problem with a hook or a setting, so do not look for one. Do not try it again unless they ask."}}}'

try {
  $pipePath = $env:AGENT_LOOKOUT_ANSWER_SOCKET
  if ($null -ne $pipePath) { $pipePath = $pipePath.Trim() }
  if ([string]::IsNullOrEmpty($pipePath)) {
    $homeDir = $env:USERPROFILE
    if ($null -ne $homeDir) { $homeDir = $homeDir.Trim() }
    if ([string]::IsNullOrEmpty($homeDir)) {
      $homeDir = [Environment]::GetFolderPath('UserProfile')
    }
    if ([string]::IsNullOrEmpty($homeDir)) { exit 0 }
    $resolved = [System.IO.Path]::GetFullPath($homeDir)
    if ($resolved.Length -gt 3) {
      $resolved = $resolved.TrimEnd('\')
    }
    $normalized = $resolved.ToLowerInvariant()
    $sha256 = [System.Security.Cryptography.SHA256]::Create()
    try {
      $digestBytes = $sha256.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($normalized))
    } finally {
      $sha256.Dispose()
    }
    $hex = -join ($digestBytes[0..15] | ForEach-Object { $_.ToString('x2') })
    $pipePath = "\\.\pipe\agent-lookout-$hex"
  }

  if ($pipePath.Length -gt 256) { exit 0 }
  if ($pipePath -notmatch '^(?i)\\\\\.\\pipe\\([A-Za-z0-9._-]+)$') { exit 0 }
  $pipeName = $Matches[1]
  if ($pipeName -eq '.' -or $pipeName -eq '..') { exit 0 }

  # Fast check so a missing Agent Lookout server exits at once without waiting.
  $probeMissing = $false
  try {
    $foundPipes = [System.IO.Directory]::GetFiles('\\.\pipe\', $pipeName)
    if ($null -ne $foundPipes -and $foundPipes.Length -eq 0) {
      $probeMissing = $true
    }
  } catch {
    # Fall through to NamedPipeClientStream.Connect if enumeration is unavailable.
  }
  if ($probeMissing) { exit 0 }

  # Give up before Claude Code would end this hook at 600 seconds.
  $limit = 580
  $maxTimeRaw = $env:AGENT_LOOKOUT_HOOK_MAX_TIME
  if ($null -ne $maxTimeRaw) { $maxTimeRaw = $maxTimeRaw.Trim() }
  if (-not [string]::IsNullOrEmpty($maxTimeRaw) -and $maxTimeRaw -match '^\d{1,5}$') {
    $parsedLimit = [int]$maxTimeRaw
    if ($parsedLimit -ge 1) { $limit = $parsedLimit }
  }

  $pipe = New-Object System.IO.Pipes.NamedPipeClientStream(
    '.',
    $pipeName,
    [System.IO.Pipes.PipeDirection]::InOut,
    [System.IO.Pipes.PipeOptions]::Asynchronous
  )
  $cts = New-Object System.Threading.CancellationTokenSource
  try {
    $pipe.Connect(2000)

    $stdinText = [Console]::In.ReadToEnd()
    $bodyBytes = [System.Text.Encoding]::UTF8.GetBytes($stdinText)
    $headerText =
      "POST /hooks/permission-request HTTP/1.1`r`n" +
      "Host: agent-lookout`r`n" +
      "Content-Type: application/json`r`n" +
      "X-Agent-Lookout-Hook: permission-request`r`n" +
      "Content-Length: $($bodyBytes.Length)`r`n" +
      "Connection: close`r`n`r`n"
    $headerBytes = [System.Text.Encoding]::ASCII.GetBytes($headerText)
    $pipe.Write($headerBytes, 0, $headerBytes.Length)
    if ($bodyBytes.Length -gt 0) {
      $pipe.Write($bodyBytes, 0, $bodyBytes.Length)
    }
    $pipe.Flush()

    $maxResponseBytes = 65536
    $responseStream = New-Object System.IO.MemoryStream
    try {
      $buf = New-Object byte[] 4096
      $deadline = [DateTime]::UtcNow.AddSeconds($limit)
      while ($true) {
        $remainingMs = [int][Math]::Floor(($deadline - [DateTime]::UtcNow).TotalMilliseconds)
        if ($remainingMs -le 0) { exit 0 }
        $readTask = $pipe.ReadAsync($buf, 0, $buf.Length, $cts.Token)
        if (-not $readTask.Wait($remainingMs)) {
          $cts.Cancel()
          exit 0
        }
        $n = $readTask.Result
        if ($n -le 0) { break }
        if ($responseStream.Length + $n -gt $maxResponseBytes) { exit 0 }
        $responseStream.Write($buf, 0, $n)
      }
      $rawBytes = $responseStream.ToArray()
    } finally {
      $responseStream.Dispose()
    }
  } finally {
    try { $cts.Cancel() } catch {}
    $cts.Dispose()
    $pipe.Dispose()
  }

  $headerEnd = -1
  for ($i = 0; $i -le $rawBytes.Length - 4; $i++) {
    if ($rawBytes[$i] -eq 13 -and $rawBytes[$i + 1] -eq 10 -and $rawBytes[$i + 2] -eq 13 -and $rawBytes[$i + 3] -eq 10) {
      $headerEnd = $i
      break
    }
  }
  if ($headerEnd -lt 0) { exit 0 }

  $respHeaders = [System.Text.Encoding]::ASCII.GetString($rawBytes, 0, $headerEnd)
  if ($respHeaders -notmatch '^HTTP/1\.[01]\s+200(?:\s|\r|$)') { exit 0 }

  $bodyStart = $headerEnd + 4
  $rawBodyLen = $rawBytes.Length - $bodyStart
  if ($rawBodyLen -le 0) { exit 0 }
  $rawBodyBytes = New-Object byte[] $rawBodyLen
  [Array]::Copy($rawBytes, $bodyStart, $rawBodyBytes, 0, $rawBodyLen)

  if ($respHeaders -match '(?im)^Transfer-Encoding:\s*[^\r\n]*\bchunked\b') {
    $decoded = New-Object System.IO.MemoryStream
    try {
      $pos = 0
      while ($pos -lt $rawBodyBytes.Length) {
        $lineEnd = -1
        for ($j = $pos; $j -lt $rawBodyBytes.Length - 1; $j++) {
          if ($rawBodyBytes[$j] -eq 13 -and $rawBodyBytes[$j + 1] -eq 10) {
            $lineEnd = $j
            break
          }
        }
        if ($lineEnd -lt 0) { exit 0 }
        $sizeLine = [System.Text.Encoding]::ASCII.GetString($rawBodyBytes, $pos, $lineEnd - $pos).Split(';', 2)[0].Trim()
        if ($sizeLine -notmatch '^[0-9a-fA-F]+$') { exit 0 }
        $chunkSize = [Convert]::ToInt32($sizeLine, 16)
        $pos = $lineEnd + 2
        if ($chunkSize -eq 0) { break }
        if ($pos + $chunkSize + 2 -gt $rawBodyBytes.Length) { exit 0 }
        $decoded.Write($rawBodyBytes, $pos, $chunkSize)
        $pos += $chunkSize + 2
      }
      $finalBodyBytes = $decoded.ToArray()
    } finally {
      $decoded.Dispose()
    }
  } else {
    $finalBodyBytes = $rawBodyBytes
  }

  $body = [System.Text.Encoding]::UTF8.GetString($finalBodyBytes)
  if ($body -ceq $allowOutput -or $body -ceq $denyOutput) {
    [Console]::Out.Write($body + "`n")
  }
} catch {
  exit 0
}
exit 0
