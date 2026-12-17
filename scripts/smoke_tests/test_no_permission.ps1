
$ErrorActionPreference = "Stop"
$Base = "http://localhost:8000/api/v1"
$AdminHeaders = $null
$Failed = $false

function Get-PlainText($s) {
    $p = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
    try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($p) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($p) }
}

try {
    $ap = Get-PlainText (Read-Host "Super Admin password" -AsSecureString)

    $admin = Invoke-RestMethod "$Base/auth/login" -Method POST `
        -ContentType "application/json" `
        -Body (@{username="superadmin";password=$ap}|ConvertTo-Json)

    $AdminHeaders = @{Authorization="Bearer $($admin.access_token)"}

    # Remove user01's access to parameter 2
    $permission = @{
        user_id=1
        camera_id=1
        parameter_id=2
        access_level="none"
    } | ConvertTo-Json

    Invoke-RestMethod "$Base/super-admin/camera-permissions" `
        -Method PUT -Headers $AdminHeaders `
        -ContentType "application/json" -Body $permission | Out-Null

    $up = Get-PlainText (Read-Host "user01 password" -AsSecureString)

    $user = Invoke-RestMethod "$Base/auth/login" -Method POST `
        -ContentType "application/json" `
        -Body (@{username="user01";password=$up}|ConvertTo-Json)

    $UserHeaders = @{Authorization="Bearer $($user.access_token)"}

    # Verify parameter is hidden
    $result = Invoke-RestMethod "$Base/configuration/cameras/1/parameters" `
        -Headers $UserHeaders

    if ($result.parameters | Where-Object {$_.parameter_id -eq 2}) {
        throw "FAIL: Parameter is visible without permission."
    }

    Write-Host "PASS: Parameter is hidden." -ForegroundColor Green

    # Verify update is denied
    try {
        Invoke-RestMethod "$Base/configuration/cameras/1/parameters/2" `
            -Method PUT -Headers $UserHeaders `
            -ContentType "application/json" `
            -Body (@{value=60}|ConvertTo-Json) | Out-Null

        throw "FAIL: User updated a parameter without permission."
    }
    catch {
        if ($_.Exception.Response -and
            [int]$_.Exception.Response.StatusCode -eq 403) {
            Write-Host "PASS: Update denied with HTTP 403." -ForegroundColor Green
        }
        else { throw }
    }
}
catch {
    Write-Host "TEST FAILED: $($_.Exception.Message)" -ForegroundColor Red
    $Failed = $true
}
finally {
    # Restore original edit permission
    if ($AdminHeaders) {
        try {
            $restore = @{
                user_id=1
                camera_id=1
                parameter_id=2
                access_level="edit"
            } | ConvertTo-Json

            Invoke-RestMethod "$Base/super-admin/camera-permissions" `
                -Method PUT -Headers $AdminHeaders `
                -ContentType "application/json" -Body $restore | Out-Null

            Write-Host "Edit permission restored." -ForegroundColor Cyan
        }
        catch {
            Write-Host "WARNING: Could not restore edit permission." -ForegroundColor Yellow
            $Failed = $true
        }
    }
}

if (-not $Failed) {
    Write-Host "`nALL NO-PERMISSION TESTS PASSED." -ForegroundColor Green
}
