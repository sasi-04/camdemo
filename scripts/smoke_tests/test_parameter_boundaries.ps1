$ErrorActionPreference = "Stop"
$Base = "http://localhost:8000/api/v1"

function Plain($s) {
    $p = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
    try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($p) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($p) }
}

$Headers = $null
$OriginalValue = $null

try {
    $password = Plain (Read-Host "user01 password" -AsSecureString)

    $login = Invoke-RestMethod "$Base/auth/login" -Method POST `
        -ContentType "application/json" `
        -Body (@{username="user01";password=$password}|ConvertTo-Json)

    $Headers = @{Authorization="Bearer $($login.access_token)"}

    $current = Invoke-RestMethod "$Base/configuration/cameras/1/parameters" `
        -Headers $Headers

    $OriginalValue = ($current.parameters |
        Where-Object {$_.parameter_id -eq 2}).value

    if ($null -eq $OriginalValue) {
        throw "Detection Sensitivity is not accessible."
    }

    # Test valid minimum and maximum
    foreach ($value in @(0,100)) {
        Invoke-RestMethod "$Base/configuration/cameras/1/parameters/2" `
            -Method PUT -Headers $Headers `
            -ContentType "application/json" `
            -Body (@{value=$value}|ConvertTo-Json) | Out-Null

        Write-Host "PASS: Value $value accepted." -ForegroundColor Green
    }

    # Test invalid values
    foreach ($value in @(-1,101)) {
        $rejected = $false

        try {
            Invoke-RestMethod "$Base/configuration/cameras/1/parameters/2" `
                -Method PUT -Headers $Headers `
                -ContentType "application/json" `
                -Body (@{value=$value}|ConvertTo-Json) | Out-Null
        }
        catch {
            if ($_.Exception.Response -and
                [int]$_.Exception.Response.StatusCode -eq 422) {
                $rejected = $true
            }
            else { throw }
        }

        if (-not $rejected) {
            throw "FAIL: Invalid value $value was accepted."
        }

        Write-Host "PASS: Value $value rejected with HTTP 422." -ForegroundColor Green
    }

    Write-Host "`nALL BOUNDARY TESTS PASSED." -ForegroundColor Green
}
catch {
    Write-Host "`nTEST FAILED: $($_.Exception.Message)" -ForegroundColor Red
}
finally {
    if ($Headers -and $null -ne $OriginalValue) {
        try {
            Invoke-RestMethod "$Base/configuration/cameras/1/parameters/2" `
                -Method PUT -Headers $Headers `
                -ContentType "application/json" `
                -Body (@{value=$OriginalValue}|ConvertTo-Json) | Out-Null

            Write-Host "Original value ($OriginalValue) restored." -ForegroundColor Cyan
        }
        catch {
            Write-Host "WARNING: Could not restore original value." -ForegroundColor Yellow
        }
    }
}