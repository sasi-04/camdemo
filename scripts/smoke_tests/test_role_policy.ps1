
$ErrorActionPreference = "Stop"
$Base = "http://localhost:8000/api/v1"
$Headers = $null
$PolicyChanged = $false
$Failed = $false

function Plain($s) {
    $p = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
    try {
        return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($p)
    }
    finally {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($p)
    }
}

try {
    $password = Plain (Read-Host "Super Admin password" -AsSecureString)

    $login = Invoke-RestMethod "$Base/auth/login" -Method POST `
        -ContentType "application/json" `
        -Body (@{username="superadmin";password=$password}|ConvertTo-Json)

    $Headers = @{Authorization="Bearer $($login.access_token)"}
    Write-Host "PASS: Super Admin login." -ForegroundColor Green

    # FIRST: Grant individual edit permission while role policy allows it.
    $permission = @{
        user_id=1
        camera_id=1
        parameter_id=2
        access_level="edit"
    } | ConvertTo-Json

    Invoke-RestMethod "$Base/super-admin/camera-permissions" `
        -Method PUT -Headers $Headers `
        -ContentType "application/json" -Body $permission | Out-Null

    Write-Host "PASS: Individual edit permission configured." -ForegroundColor Green

    # SECOND: Disable the entire user role for this parameter.
    $policy = @{
        role="user"
        can_view=$false
        can_edit=$false
    } | ConvertTo-Json

    Invoke-RestMethod "$Base/super-admin/policies/2" `
        -Method PUT -Headers $Headers `
        -ContentType "application/json" -Body $policy | Out-Null

    $PolicyChanged = $true
    Write-Host "PASS: User role policy disabled." -ForegroundColor Green

    # Log in as user01.
    $up = Plain (Read-Host "user01 password" -AsSecureString)

    $user = Invoke-RestMethod "$Base/auth/login" -Method POST `
        -ContentType "application/json" `
        -Body (@{username="user01";password=$up}|ConvertTo-Json)

    $uh = @{Authorization="Bearer $($user.access_token)"}

    # Verify parameter is hidden.
    $result = Invoke-RestMethod "$Base/configuration/cameras/1/parameters" `
        -Headers $uh

    if ($result.parameters | Where-Object {$_.parameter_id -eq 2}) {
        throw "FAIL: Role policy did not prevent viewing."
    }

    Write-Host "PASS: Role policy prevented viewing." -ForegroundColor Green

    # Verify update is denied.
    try {
        Invoke-RestMethod "$Base/configuration/cameras/1/parameters/2" `
            -Method PUT -Headers $uh `
            -ContentType "application/json" `
            -Body (@{value=60}|ConvertTo-Json) | Out-Null

        throw "FAIL: Role policy allowed editing."
    }
    catch {
        if ($_.Exception.Response -and
            [int]$_.Exception.Response.StatusCode -eq 403) {
            Write-Host "PASS: Role policy prevented editing (403)." -ForegroundColor Green
        }
        else {
            throw
        }
    }
}
catch {
    Write-Host "`nTEST FAILED: $($_.Exception.Message)" -ForegroundColor Red
    $Failed = $true
}
finally {
    if ($Headers -and $PolicyChanged) {
        try {
            $restore = @{
                role="user"
                can_view=$true
                can_edit=$true
            } | ConvertTo-Json

            Invoke-RestMethod "$Base/super-admin/policies/2" `
                -Method PUT -Headers $Headers `
                -ContentType "application/json" -Body $restore | Out-Null

            Write-Host "Original role policy restored." -ForegroundColor Cyan
        }
        catch {
            Write-Host "WARNING: Role policy restoration failed. Restore it manually." -ForegroundColor Yellow
            $Failed = $true
        }
    }
}

if (-not $Failed) {
    Write-Host "`nALL ROLE POLICY TESTS PASSED." -ForegroundColor Green
}
