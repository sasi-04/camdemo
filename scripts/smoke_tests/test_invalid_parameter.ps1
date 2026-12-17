$ErrorActionPreference = "Stop"
$Base = "http://localhost:8000/api/v1"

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

    $ah = @{Authorization="Bearer $($admin.access_token)"}

    # Enable user-role access to parameter 2
    $policy = @{role="user";can_view=$true;can_edit=$true}|ConvertTo-Json

    Invoke-RestMethod "$Base/super-admin/policies/2" -Method PUT `
        -Headers $ah -ContentType "application/json" -Body $policy | Out-Null

    # Grant user01 edit permission on parameter 2, CAM 1
    $permission = @{
        user_id=1
        camera_id=1
        parameter_id=2
        access_level="edit"
    }|ConvertTo-Json

    Invoke-RestMethod "$Base/super-admin/camera-permissions" -Method PUT `
        -Headers $ah -ContentType "application/json" -Body $permission | Out-Null

    $up = Get-PlainText (Read-Host "user01 password" -AsSecureString)

    $user = Invoke-RestMethod "$Base/auth/login" -Method POST `
        -ContentType "application/json" `
        -Body (@{username="user01";password=$up}|ConvertTo-Json)

    $uh = @{Authorization="Bearer $($user.access_token)"}

    $before = Invoke-RestMethod "$Base/configuration/cameras/1/parameters" `
        -Headers $uh

    $old = ($before.parameters |
        Where-Object {$_.parameter_id -eq 2}).value

    try {
        Invoke-RestMethod "$Base/configuration/cameras/1/parameters/2" `
            -Method PUT -Headers $uh -ContentType "application/json" `
            -Body (@{value=150}|ConvertTo-Json) | Out-Null

        throw "FAIL: API accepted invalid value 150."
    }
    catch {
        if ($_.Exception.Response -and
            [int]$_.Exception.Response.StatusCode -eq 422) {
            Write-Host "PASS: Invalid value rejected with HTTP 422." -ForegroundColor Green
        }
        else {
            throw
        }
    }

    $after = Invoke-RestMethod "$Base/configuration/cameras/1/parameters" `
        -Headers $uh

    $new = ($after.parameters |
        Where-Object {$_.parameter_id -eq 2}).value

    if ($old -ne $new) {
        throw "FAIL: Parameter changed after invalid update."
    }

    Write-Host "PASS: Stored value unchanged ($new)." -ForegroundColor Green
}
catch {
    Write-Host "TEST FAILED: $($_.Exception.Message)" -ForegroundColor Red
}