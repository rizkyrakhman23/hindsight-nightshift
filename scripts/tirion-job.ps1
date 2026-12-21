param(
  [Parameter(Mandatory = $true)][string]$Spec,
  [string]$Model = "qwen/qwen4-35b-a3b",
  [int]$Timeout = 900
)
# Runs one Tirion headless job from a spec file and prints a one-line summary of the result.
$env:Path = [Environment]::GetEnvironmentVariable('Path', 'User') + ';' + [Environment]::GetEnvironmentVariable('Path', 'Machine')
$out = tirion --prompt "@$Spec" --build-provider-profile vllm --build-base-model $Model --access workspace --format result-json --timeout $Timeout 2>$null | Select-Object -Last 1
$j = $out | ConvertFrom-Json
"{0} steps={1} tools={2} in={3} out={4} usd_micro={5} session={6} err={7}" -f $j.outcome.status, $j.model_steps, $j.tools.calls, $j.usage.session.input_tokens, $j.usage.session.output_tokens, $j.usage.session.estimated_usd_micros, $j.session_id, $j.error
