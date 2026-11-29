$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Devices.Geolocation.Geolocator,Windows.Devices.Geolocation,ContentType=WindowsRuntime]
$null = [Windows.Devices.Geolocation.Geoposition,Windows.Devices.Geolocation,ContentType=WindowsRuntime]
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
} | Select-Object -First 1
$sensor = [Windows.Devices.Geolocation.Geolocator]::new()
$sensor.DesiredAccuracy = 'High'
while ($true) {
    try {
        $operation = $sensor.GetGeopositionAsync([TimeSpan]::FromSeconds(10), [TimeSpan]::FromSeconds(12))
        $task = $asTask.MakeGenericMethod([Windows.Devices.Geolocation.Geoposition]).Invoke($null, @($operation))
        if ($task.Wait(15000)) {
            $location = $task.Result.Coordinate
            @{
                lat = $location.Point.Position.Latitude
                lon = $location.Point.Position.Longitude
                accuracy_m = $location.Accuracy
                time = $location.Timestamp.ToUniversalTime().ToString('O')
            } | ConvertTo-Json -Compress
        }
    } catch [System.Exception] {
        # Windows can temporarily withhold location after roaming or a permission change.
    }
    Start-Sleep -Seconds 4
}
