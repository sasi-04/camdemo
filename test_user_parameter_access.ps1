
$ErrorActionPreference = "Stop"
$Base = "http://localhost:8000/api/v1"

function Get-SecureText($SecureValue) {
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($SecureValue)
    try {
        return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
    }
    finally {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)
    }
}

try {
    # Optional setup: unblock camera and grant edit permission.
    $AdminToken = (Read-Host "Paste fresh Super Admin access token (or press Enter to skip)").Trim()

if ($AdminToken -match '[\x00-\x1F\x7F]') {
    throw "Token contains invalid control characters. Paste it again."
}
    if ($AdminToken) {
        $AdminHeaders = @{ Authorization = "Bearer $AdminToken" }

        Write-Host "`nUnblocking CAM 1..."
        Invoke-RestMethod `
            -Uri "$Base/admin/users/1/cameras/1/unblock" `
            -Method PATCH `
            -Headers $AdminHeaders | ConvertTo-Json -Depth 5

        Write-Host "`nGranting user01 edit permission..."
        $PermissionBody = @{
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
            -Body $PermissionBody | ConvertTo-Json -Depth 5
    }

    # Log in as user01.
    $PasswordSecure = Read-Host "Enter user01 password (Test@123)" -AsSecureString
    $Password = Get-SecureText $PasswordSecure

    $LoginBody = @{
        username = "user01"
        password = $Password
    } | ConvertTo-Json

    $Login = Invoke-RestMethod `
        -Uri "$Base/auth/login" `
        -Method POST `
        -ContentType "application/json" `
        -Body $LoginBody

    $UserHeaders = @{
        Authorization = "Bearer $($Login.access_token)"
    }

    Write-Host "`nLOGIN SUCCESSFUL" -ForegroundColor Green

    # Test reading parameters.
    Write-Host "`nTesting parameter retrieval..."

    $Result = Invoke-RestMethod `
        -Uri "$Base/configuration/cameras/1/parameters" `
        -Method GET `
        -Headers $UserHeaders

    $Result | ConvertTo-Json -Depth 10

    # Test updating Motion Detection.
    Write-Host "`nTesting parameter update..."

    $UpdateBody = @{ value = $false } | ConvertTo-Json

    $Updated = Invoke-RestMethod `
        -Uri "$Base/configuration/cameras/1/parameters/1" `
        -Method PUT `
        -Headers $UserHeaders `
        -ContentType "application/json" `
        -Body $UpdateBody

    $Updated | ConvertTo-Json -Depth 10

    Write-Host "`nPASS: user01 successfully viewed and updated the parameter." -ForegroundColor Green
}
catch {
    Write-Host "`nTEST FAILED: $($_.Exception.Message)" -ForegroundColor Red

    if ($_.Exception.Response) {
        $Reader = [System.IO.StreamReader]::new(
            $_.Exception.Response.GetResponseStream()
        )
        Write-Host $Reader.ReadToEnd()
    }
}
