
$ErrorActionPreference = "Stop"
$Base = "http://localhost:8000/api/v1"

function Get-PlainText($SecureValue) {
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($SecureValue)
    try {
        return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
    }
    finally {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)
    }
}

$AdminHeaders = $null
$Failed = $false

try {
    # Super Admin login
    $AdminPassword = Get-PlainText (Read-Host "Super Admin password" -AsSecureString)

    $AdminLogin = Invoke-RestMethod `
        -Uri "$Base/auth/login" `
        -Method POST `
        -ContentType "application/json" `
        -Body (@{username="superadmin"; password=$AdminPassword} | ConvertTo-Json)

    $AdminHeaders = @{ Authorization = "Bearer $($AdminLogin.access_token)" }

    # User01 login
    $UserPassword = Get-PlainText (Read-Host "user01 password" -AsSecureString)

    $UserLogin = Invoke-RestMethod `
        -Uri "$Base/auth/login" `
        -Method POST `
        -ContentType "application/json" `
        -Body (@{username="user01"; password=$UserPassword} | ConvertTo-Json)

    $UserHeaders = @{ Authorization = "Bearer $($UserLogin.access_token)" }

    Write-Host "`nBlocking CAM 1 for user01..." -ForegroundColor Cyan

    Invoke-RestMethod `
        -Uri "$Base/admin/users/1/cameras/1/block" `
        -Method PATCH `
        -Headers $AdminHeaders | Out-Null

    Write-Host "PASS: Camera blocked." -ForegroundColor Green

    # Test that user01 cannot read the parameter
    Write-Host "`nTesting parameter read..."

    try {
        $ReadResult = Invoke-RestMethod `
            -Uri "$Base/configuration/cameras/1/parameters" `
            -Method GET `
            -Headers $UserHeaders

        $Visible = $ReadResult.parameters |
            Where-Object { $_.parameter_id -eq 1 }

        if ($Visible) {
            Write-Host "FAIL: Blocked user can still read the parameter." -ForegroundColor Red
            $Failed = $true
        }
        else {
            Write-Host "PASS: Parameter is not visible." -ForegroundColor Green
        }
    }
    catch {
        $Status = [int]$_.Exception.Response.StatusCode
        if ($Status -eq 403) {
            Write-Host "PASS: Read denied with HTTP 403." -ForegroundColor Green
        }
        else {
            throw
        }
    }

    # Test that user01 cannot edit the parameter
    Write-Host "`nTesting parameter update..."

    try {
        Invoke-RestMethod `
            -Uri "$Base/configuration/cameras/1/parameters/1" `
            -Method PUT `
            -Headers $UserHeaders `
            -ContentType "application/json" `
            -Body (@{value=$false} | ConvertTo-Json) | Out-Null

        Write-Host "FAIL: Blocked user can still edit the parameter." -ForegroundColor Red
        $Failed = $true
    }
    catch {
        $Status = [int]$_.Exception.Response.StatusCode
        if ($Status -eq 403) {
            Write-Host "PASS: Edit denied with HTTP 403." -ForegroundColor Green
        }
        else {
            throw
        }
    }
}
catch {
    Write-Host "`nTEST ERROR: $($_.Exception.Message)" -ForegroundColor Red
    $Failed = $true
}
finally {
    # Always restore camera assignment
    if ($AdminHeaders) {
        try {
            Invoke-RestMethod `
                -Uri "$Base/admin/users/1/cameras/1/unblock" `
                -Method PATCH `
                -Headers $AdminHeaders | Out-Null

            Write-Host "`nCAM 1 unblocked. Assignment restored." -ForegroundColor Cyan
        }
        catch {
            Write-Host "WARNING: Could not unblock CAM 1. Restore it manually." -ForegroundColor Yellow
            $Failed = $true
        }
    }
}

if ($Failed) {
    Write-Host "`nBLOCKED CAMERA TEST FAILED." -ForegroundColor Red
}
else {
    Write-Host "`nALL BLOCKED CAMERA TESTS PASSED." -ForegroundColor Green
}
