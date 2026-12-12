param(
  [Parameter(Position=0)] [string]$Command = "status",
  [Parameter(Position=1)] [string]$Arg = ""
)

$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Root

if ($Arg) {
  node "$Root\src\cli.js" $Command $Arg
} else {
  node "$Root\src\cli.js" $Command
}
