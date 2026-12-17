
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

$AdminToken = $null
$AdminHeaders = $null

try {
    # Log in as Super Admin
    $AdminPassword = Get-PlainText (Read-Host "Super Admin password" -AsSecureString)

    $AdminLogin = Invoke-RestMethod `
        -Uri "$Base/auth/login" `
        -Method POST `
        -ContentType "application/json" `
        -Body (@{username="superadmin"; password=$AdminPassword} | ConvertTo-Json)

    $AdminToken = $AdminLogin.access_token
    $AdminHeaders = @{Authorization = "Bearer $AdminToken"}

    # Change user01's permission to view-only
    $PermissionBody = @{
        user_id = 1
        camera_id = 1
        parameter_id = 1
        access_level = "view"
    } | ConvertTo-Json

    Invoke-RestMethod `
        -Uri "$Base/super-admin/camera-permissions" `
        -Method PUT `
        -Headers $AdminHeaders `
        -ContentType "application/json" `
        -Body $PermissionBody | Out-Null

    Write-Host "PASS: View-only permission configured." -ForegroundColor Green

    # Log in as user01
    $UserPassword = Get-PlainText (Read-Host "user01 password" -AsSecureString)

    $UserLogin = Invoke-RestMethod `
        -Uri "$Base/auth/login" `
        -Method POST `
        -ContentType "application/json" `
        -Body (@{username="user01"; password=$UserPassword} | ConvertTo-Json)

    $UserHeaders = @{Authorization = "Bearer $($UserLogin.access_token)"}

    # Verify reading is allowed
    $ReadResult = Invoke-RestMethod `
        -Uri "$Base/configuration/cameras/1/parameters" `
        -Method GET `
        -Headers $UserHeaders

    $Parameter = $ReadResult.parameters |
        Where-Object { $_.parameter_id -eq 1 }

    if (-not $Parameter) {
        throw "View-only user could not read Motion Detection."
    }

    Write-Host "PASS: user01 can view Motion Detection." -ForegroundColor Green

    # Verify editing is denied
    $Denied = $false

    try {
        Invoke-RestMethod `
            -Uri "$Base/configuration/cameras/1/parameters/1" `
            -Method PUT `
            -Headers $UserHeaders `
            -ContentType "application/json" `
            -Body (@{value=$true} | ConvertTo-Json) | Out-Null
    }
    catch {
        $Status = [int]$_.Exception.Response.StatusCode
        if ($Status -eq 403) {
            $Denied = $true
        }
        else {
            throw
        }
    }

    if (-not $Denied) {
        throw "SECURITY FAILURE: View-only user was able to edit the parameter."
    }

    Write-Host "PASS: Editing correctly denied with HTTP 403." -ForegroundColor Green
}
catch {
    Write-Host "`nTEST FAILED: $($_.Exception.Message)" -ForegroundColor Red
}
finally {
    # Restore edit access for the next test
    if ($AdminHeaders) {
        try {
            $RestoreBody = @{
                user_id = 1
                camera_id = 1
                parameter_id = 1
                access_level = "edit"
            } | ConvertTo-Json

            Invoke-RestMethod `
                -Uri "$Base/super-admin/camera-permissions" `
                -Method PUT `
                -Headers $AdminHeaders `
                -ContentType "application/json" `
                -Body $RestoreBody | Out-Null

            Write-Host "Edit permission restored." -ForegroundColor Cyan
        }
        catch {
            Write-Host "WARNING: Could not restore edit permission. Check it manually." -ForegroundColor Yellow
        }
    }
}
