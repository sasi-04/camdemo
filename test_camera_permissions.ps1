
$ErrorActionPreference = "Stop"
$Base = "http://localhost:8000/api/v1"

Write-Host "`n=== CAMERA PARAMETER AUTOMATED TEST ===" -ForegroundColor Cyan

# Enter the Super Admin token locally. Do not share it.
$SecureToken = Read-Host "Paste your Super Admin access token"
$Headers = @{
    Authorization = "Bearer $SecureToken"
    Accept = "application/json"
}

function Invoke-ApiTest($Name, $Method, $Path, $Body = $null) {
    Write-Host "`nTesting: $Name" -ForegroundColor Yellow

    $Params = @{
        Uri = "$Base$Path"
        Method = $Method
        Headers = $Headers
    }

    if ($null -ne $Body) {
        $Params.ContentType = "application/json"
        $Params.Body = $Body | ConvertTo-Json -Depth 10
    }

    $Response = Invoke-RestMethod @Params
    $Response | ConvertTo-Json -Depth 10
    return $Response
}

try {
    # 1. Unblock user01 on CAM 1
    Invoke-ApiTest `
        "Unblock user01 on CAM 1" `
        "PATCH" `
        "/admin/users/1/cameras/1/unblock"

    # 2. Grant edit permission for Motion Detection
    $Permission = @{
        user_id = 1
        camera_id = 1
        parameter_id = 1
        access_level = "edit"
    }

    Invoke-ApiTest `
        "Grant Motion Detection edit permission" `
        "PUT" `
        "/super-admin/camera-permissions" `
        $Permission

    # 3. Retrieve camera parameters as Super Admin
    Invoke-ApiTest `
        "Retrieve CAM 1 parameters" `
        "GET" `
        "/configuration/cameras/1/parameters"

    Write-Host "`nSETUP COMPLETED." -ForegroundColor Green
    Write-Host "Next, test the update using user01's own access token."
}
catch {
    Write-Host "`nTEST FAILED:" -ForegroundColor Red
    Write-Host $_.Exception.Message -ForegroundColor Red

    if ($_.Exception.Response) {
        $Reader = [System.IO.StreamReader]::new(
            $_.Exception.Response.GetResponseStream()
        )
        Write-Host $Reader.ReadToEnd()
    }
}
