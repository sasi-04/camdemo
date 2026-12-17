$ErrorActionPreference = 'Stop'
$Base = 'http://localhost:8000/api/v1'

function Convert-SecureToPlainText([Security.SecureString]$SecureValue) {
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($SecureValue)
    try {
        return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
    }
    finally {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
    }
}

Write-Host 'Logging in as Super Admin...' -ForegroundColor Cyan
$password = Convert-SecureToPlainText (Read-Host 'Super Admin password' -AsSecureString)
$loginBody = @{
    username = 'superadmin'
    password = $password
} | ConvertTo-Json

$login = Invoke-RestMethod -Uri "$Base/auth/login" -Method POST `
    -ContentType 'application/json' -Body $loginBody

if (-not $login.access_token) {
    throw 'Login response did not contain an access token.'
}

$headers = @{ Authorization = "Bearer $($login.access_token)" }

# The existing Integer type has configuration_schema.maximum = 1000.
# BLE Event Matching Window uses 3000 ms, so the shared Integer type limit
# must accommodate it. Per-parameter validation_rules continue to enforce
# each parameter's own narrower min/max range.
Write-Host 'Updating the Integer type upper limit to 30000...' -ForegroundColor Cyan
$typeSchemaBody = @{
    configuration_schema = @{
        data_type = 'integer'
        minimum = 0
        maximum = 30000
    }
} | ConvertTo-Json -Depth 10
$null = Invoke-RestMethod -Uri "$Base/super-admin/parameter-types/2" -Method PATCH `
    -Headers $headers -ContentType 'application/json' -Body $typeSchemaBody
Write-Host 'Integer type limit updated: 0 to 30000.' -ForegroundColor Green

Write-Host 'Loading existing parameter definitions...' -ForegroundColor Cyan
$existingResponse = Invoke-RestMethod -Uri "$Base/super-admin/parameters" -Headers $headers
if ($existingResponse -is [System.Array]) {
    $existing = @($existingResponse)
}
elseif ($existingResponse.parameters) {
    $existing = @($existingResponse.parameters)
}
else {
    $existing = @()
}

# These are the exact 21 selected items. Existing definitions are never overwritten.
# The BLE Event Matching Window keeps its own per-parameter limit of 10000 ms.
$definitions = @(
    [ordered]@{ name='Camera Enabled'; key='camera_enabled'; description='Enables or disables the camera device.'; parameter_type_id=1; default_value=$true; validation_rules=@{}; options=@() },
    [ordered]@{ name='Frame Width'; key='frame_width_pixels'; description='Camera frame width in pixels.'; parameter_type_id=2; default_value=640; validation_rules=@{min=160;max=3840}; options=@() },
    [ordered]@{ name='Frame Height'; key='frame_height_pixels'; description='Camera frame height in pixels.'; parameter_type_id=2; default_value=640; validation_rules=@{min=120;max=2160}; options=@() },
    [ordered]@{ name='Frame Rate (FPS)'; key='frame_rate_fps'; description='Camera capture frame rate in frames per second.'; parameter_type_id=2; default_value=15; validation_rules=@{min=1;max=60}; options=@() },
    [ordered]@{ name='Auto Exposure'; key='auto_exposure'; description='Enables automatic camera exposure.'; parameter_type_id=1; default_value=$true; validation_rules=@{}; options=@() },
    [ordered]@{ name='Camera Gain'; key='camera_gain'; description='Camera sensor gain level (device-specific scale).'; parameter_type_id=2; default_value=50; validation_rules=@{min=0;max=100}; options=@() },
    [ordered]@{ name='Brightness'; key='brightness'; description='Image brightness adjustment (device-specific scale).'; parameter_type_id=2; default_value=50; validation_rules=@{min=0;max=100}; options=@() },
    [ordered]@{ name='Contrast'; key='contrast'; description='Image contrast adjustment (device-specific scale).'; parameter_type_id=2; default_value=50; validation_rules=@{min=0;max=100}; options=@() },
    [ordered]@{ name='Detection Enabled'; key='detection_enabled'; description='Enables passenger object detection.'; parameter_type_id=1; default_value=$true; validation_rules=@{}; options=@() },
    [ordered]@{ name='Detection Confidence Threshold'; key='detection_confidence_threshold'; description='Minimum detector confidence required to keep a person detection.'; parameter_type_id=3; default_value=0.50; validation_rules=@{min=0.0;max=1.0}; options=@() },
    [ordered]@{ name='NMS IoU Threshold'; key='nms_iou_threshold'; description='Non-maximum suppression intersection-over-union threshold.'; parameter_type_id=3; default_value=0.45; validation_rules=@{min=0.0;max=1.0}; options=@() },
    [ordered]@{ name='Person Class Detection Only'; key='person_class_detection_only'; description='Restricts detection output to the person class.'; parameter_type_id=1; default_value=$true; validation_rules=@{}; options=@() },
    [ordered]@{ name='Passenger Tracking Enabled'; key='passenger_tracking_enabled'; description='Enables temporal tracking of detected passengers.'; parameter_type_id=1; default_value=$true; validation_rules=@{}; options=@() },
    [ordered]@{ name='Tracking Buffer'; key='tracking_buffer_frames'; description='Number of frames retained by the tracker.'; parameter_type_id=2; default_value=30; validation_rules=@{min=1;max=300}; options=@() },
    [ordered]@{ name='Maximum Lost Track Frames'; key='maximum_lost_track_frames'; description='Maximum consecutive frames a track may be missing before removal.'; parameter_type_id=2; default_value=30; validation_rules=@{min=1;max=300}; options=@() },
    [ordered]@{ name='Detection Zone Enabled'; key='detection_zone_enabled'; description='Enables region-of-interest filtering.'; parameter_type_id=1; default_value=$true; validation_rules=@{}; options=@() },
    [ordered]@{ name='Decision Line Position'; key='decision_line_position_percent'; description='Decision line position as a percentage of the configured image axis.'; parameter_type_id=2; default_value=70; validation_rules=@{min=0;max=100}; options=@() },
    [ordered]@{ name='Minimum Passenger Waiting Time'; key='minimum_passenger_waiting_time_seconds'; description='Minimum dwell time in seconds used by passenger association.'; parameter_type_id=3; default_value=1.0; validation_rules=@{min=0.1;max=30.0}; options=@() },
    [ordered]@{ name='BLE Association Enabled'; key='ble_association_enabled'; description='Enables BLE event and camera-track association.'; parameter_type_id=1; default_value=$true; validation_rules=@{}; options=@() },
    [ordered]@{ name='BLE Event Matching Window'; key='ble_event_matching_window_ms'; description='BLE-to-camera event matching window in milliseconds.'; parameter_type_id=2; default_value=3000; validation_rules=@{min=100;max=10000}; options=@() },
    [ordered]@{ name='Passenger Association Confidence Threshold'; key='passenger_association_confidence_threshold'; description='Minimum association confidence required to match a BLE event to a passenger track.'; parameter_type_id=3; default_value=0.70; validation_rules=@{min=0.0;max=1.0}; options=@() }
)

$created = 0
$skipped = 0
foreach ($definition in $definitions) {
    $match = $existing | Where-Object { $_.key -eq $definition.key } | Select-Object -First 1
    if ($match) {
        Write-Host "SKIP: $($definition.name) already exists (ID $($match.id))." -ForegroundColor Yellow
        $skipped++
        continue
    }

    try {
        $body = $definition | ConvertTo-Json -Depth 10
        $result = Invoke-RestMethod -Uri "$Base/super-admin/parameters" -Method POST `
            -Headers $headers -ContentType 'application/json' -Body $body

        $createdId = $result.id
        if (-not $createdId -and $result.parameter) { $createdId = $result.parameter.id }
        Write-Host "CREATED: $($definition.name) | ID: $createdId" -ForegroundColor Green
        $created++
    }
    catch {
        Write-Host "FAILED: $($definition.name)" -ForegroundColor Red
        Write-Host $_.Exception.Message -ForegroundColor Red
        throw
    }
}

Write-Host "`nFinished. Created: $created | Already existed: $skipped | Selected definitions: $($definitions.Count)" -ForegroundColor Cyan
Write-Host 'No existing parameter definitions or camera values were deleted or overwritten.' -ForegroundColor Green
