"""
Windows DirectShow hardware enumeration and native UVC parameter control bridge.

Uses a single persistent PowerShell/.NET COM worker (`ICreateDevEnum`, `IAMVideoProcAmp`,
`IAMCameraControl`) for 100% deterministic, crash-safe access to:
  - Exact DirectShow enumeration order matching OpenCV `CAP_DSHOW`
  - Stable hardware `DevicePath` / `InstanceId` (VID/PID) — excludes virtual cameras
    such as `OBS Virtual Camera` whose `DevicePath` is empty
  - Native per-device min, max, step, default, caps, current value, and auto/manual flags
    for Brightness, Contrast, Saturation, Sharpness, Gain, Exposure, and Auto Exposure.
"""

from __future__ import annotations

import json
import logging
import re
import subprocess
import threading
from typing import Any, Optional

logger = logging.getLogger("directshow_control")

_PS_HELPER = r"""
$ErrorActionPreference = 'Stop'
$cs = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;

public class DShowBridge {
    [ComImport, Guid("62BE5D10-60EB-11d0-BD3B-00A0C911CE86")]
    class CreateDevEnum {}

    [ComImport, Guid("29840822-5B84-11D0-BD3B-00A0C911CE86"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface ICreateDevEnum {
        [PreserveSig]
        int CreateClassEnumerator([In] ref Guid pType, [Out] out IEnumMoniker ppEnumMoniker, [In] int dwFlags);
    }

    [ComImport, Guid("55272A00-42CB-11CE-8135-00AA004BB851"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IPropertyBag {
        [PreserveSig]
        int Read([In, MarshalAs(UnmanagedType.LPWStr)] string pszPropName, [In, Out, MarshalAs(UnmanagedType.Struct)] ref object pVar, [In] IntPtr pErrorLog);
        [PreserveSig]
        int Write([In, MarshalAs(UnmanagedType.LPWStr)] string pszPropName, [In, MarshalAs(UnmanagedType.Struct)] ref object pVar);
    }

    [ComImport, Guid("56a86895-0ad4-11ce-b03a-0020af0ba770"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IBaseFilter {}

    [ComImport, Guid("C6E13360-30AC-11d0-A18C-00A0C9118956"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAMVideoProcAmp {
        [PreserveSig]
        int GetRange(int Property, out int pMin, out int pMax, out int pSteppingDelta, out int pDefault, out int pCapsFlags);
        [PreserveSig]
        int Set(int Property, int lValue, int Flags);
        [PreserveSig]
        int Get(int Property, out int lValue, out int Flags);
    }

    [ComImport, Guid("C6E13370-30AC-11d0-A18C-00A0C9118956"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAMCameraControl {
        [PreserveSig]
        int GetRange(int Property, out int pMin, out int pMax, out int pSteppingDelta, out int pDefault, out int pCapsFlags);
        [PreserveSig]
        int Set(int Property, int lValue, int Flags);
        [PreserveSig]
        int Get(int Property, out int lValue, out int Flags);
    }

    private static string Esc(string s) {
        if (s == null) return "";
        return s.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", "").Replace("\n", "");
    }

    private static string PropJson(string key, bool supported, int min, int max, int step, int def, int caps, int cur, int flags, int hr) {
        if (!supported) {
            return "\"" + key + "\":{\"supported\":false,\"hr\":\"0x" + hr.ToString("X8") + "\"}";
        }
        return "\"" + key + "\":{\"supported\":true,\"min\":" + min + ",\"max\":" + max + ",\"step\":" + step + ",\"default\":" + def + ",\"caps\":" + caps + ",\"current\":" + cur + ",\"flags\":" + flags + "}";
    }

    public static string HandleCommand(string op, string targetPath, string propKey, int value, int flags) {
        var cat = new Guid("860BB310-5D01-11d0-BD3B-00A0C911CE86");
        var bagGuid = typeof(IPropertyBag).GUID;
        var filterGuid = typeof(IBaseFilter).GUID;
        var devEnum = (ICreateDevEnum)new CreateDevEnum();
        IEnumMoniker enumMoniker = null;
        if (devEnum.CreateClassEnumerator(ref cat, out enumMoniker, 0) != 0 || enumMoniker == null) {
            Marshal.ReleaseComObject(devEnum);
            return "{\"ok\":true,\"devices\":[]}";
        }
        var vpaMap = new Dictionary<string, int> {
            {"brightness", 0}, {"contrast", 1}, {"saturation", 3}, {"sharpness", 4}, {"gain", 9}
        };
        var ccMap = new Dictionary<string, int> {
            {"exposure", 4}
        };
        var list = new List<string>();
        IMoniker[] monikers = new IMoniker[1];
        int idx = 0;
        string targetNorm = (targetPath ?? "").Trim().ToLowerInvariant();
        while (enumMoniker.Next(1, monikers, IntPtr.Zero) == 0) {
            object bagObj;
            monikers[0].BindToStorage(null, null, ref bagGuid, out bagObj);
            var bag = (IPropertyBag)bagObj;
            object nameObj = "", pathObj = "";
            bag.Read("FriendlyName", ref nameObj, IntPtr.Zero);
            bag.Read("DevicePath", ref pathObj, IntPtr.Zero);
            Marshal.ReleaseComObject(bag);
            string name = Convert.ToString(nameObj) ?? "";
            string path = Convert.ToString(pathObj) ?? "";
            string pathNorm = path.Trim().ToLowerInvariant();

            if (op == "list") {
                bool isPhysical = pathNorm.StartsWith("\\\\?\\usb#");
                var controls = new List<string>();
                if (isPhysical) {
                    object fObj;
                    monikers[0].BindToObject(null, null, ref filterGuid, out fObj);
                    var vpa = fObj as IAMVideoProcAmp;
                    foreach (var kv in vpaMap) {
                        if (vpa == null) {
                            controls.Add(PropJson(kv.Key, false, 0,0,0,0,0,0,0, -1));
                            continue;
                        }
                        int mn, mx, st, df, cp, cr, fl;
                        int hr = vpa.GetRange(kv.Value, out mn, out mx, out st, out df, out cp);
                        if (hr == 0) { vpa.Get(kv.Value, out cr, out fl); controls.Add(PropJson(kv.Key, true, mn, mx, st, df, cp, cr, fl, 0)); }
                        else { controls.Add(PropJson(kv.Key, false, 0,0,0,0,0,0,0, hr)); }
                    }
                    var cc = fObj as IAMCameraControl;
                    foreach (var kv in ccMap) {
                        if (cc == null) {
                            controls.Add(PropJson(kv.Key, false, 0,0,0,0,0,0,0, -1));
                            continue;
                        }
                        int mn, mx, st, df, cp, cr, fl;
                        int hr = cc.GetRange(kv.Value, out mn, out mx, out st, out df, out cp);
                        if (hr == 0) { cc.Get(kv.Value, out cr, out fl); controls.Add(PropJson(kv.Key, true, mn, mx, st, df, cp, cr, fl, 0)); }
                        else { controls.Add(PropJson(kv.Key, false, 0,0,0,0,0,0,0, hr)); }
                    }
                    Marshal.ReleaseComObject(fObj);
                }
                list.Add("{\"index\":" + idx + ",\"friendly_name\":\"" + Esc(name) + "\",\"device_path\":\"" + Esc(pathNorm) + "\",\"is_physical\":" + (isPhysical ? "true" : "false") + ",\"controls\":{" + string.Join(",", controls) + "}}");
            } else if (op == "set" && pathNorm == targetNorm) {
                object fObj;
                monikers[0].BindToObject(null, null, ref filterGuid, out fObj);
                int hr = -1;
                int readVal = 0;
                int readFlags = 0;
                if (propKey == "auto_exposure") {
                    var cc = fObj as IAMCameraControl;
                    if (cc != null) {
                        int curVal, curFlags;
                        hr = cc.Get(4, out curVal, out curFlags);
                        if (hr == 0) {
                            int targetFlags = (value != 0) ? 1 : 2;
                            hr = cc.Set(4, curVal, targetFlags);
                            if (hr == 0) { cc.Get(4, out readVal, out readFlags); }
                        }
                    }
                } else if (vpaMap.ContainsKey(propKey)) {
                    var vpa = fObj as IAMVideoProcAmp;
                    if (vpa != null) {
                        int pid = vpaMap[propKey];
                        hr = vpa.Set(pid, value, flags);
                        if (hr == 0) { vpa.Get(pid, out readVal, out readFlags); }
                    }
                } else if (ccMap.ContainsKey(propKey)) {
                    var cc = fObj as IAMCameraControl;
                    if (cc != null) {
                        int pid = ccMap[propKey];
                        hr = cc.Set(pid, value, flags);
                        if (hr == 0) { cc.Get(pid, out readVal, out readFlags); }
                    }
                }
                Marshal.ReleaseComObject(fObj);
                Marshal.ReleaseComObject(monikers[0]);
                Marshal.ReleaseComObject(enumMoniker);
                Marshal.ReleaseComObject(devEnum);
                bool ok = (hr == 0);
                return "{\"ok\":" + (ok ? "true" : "false") + ",\"hr\":\"0x" + hr.ToString("X8") + "\",\"value\":" + readVal + ",\"flags\":" + readFlags + "}";
            } else if (op == "get" && pathNorm == targetNorm) {
                object fObj;
                monikers[0].BindToObject(null, null, ref filterGuid, out fObj);
                int hr = -1; int readVal = 0; int readFlags = 0;
                if (propKey == "auto_exposure") {
                    var cc = fObj as IAMCameraControl;
                    if (cc != null) { hr = cc.Get(4, out readVal, out readFlags); }
                } else if (vpaMap.ContainsKey(propKey)) {
                    var vpa = fObj as IAMVideoProcAmp;
                    if (vpa != null) { hr = vpa.Get(vpaMap[propKey], out readVal, out readFlags); }
                } else if (ccMap.ContainsKey(propKey)) {
                    var cc = fObj as IAMCameraControl;
                    if (cc != null) { hr = cc.Get(ccMap[propKey], out readVal, out readFlags); }
                }
                Marshal.ReleaseComObject(fObj);
                Marshal.ReleaseComObject(monikers[0]);
                Marshal.ReleaseComObject(enumMoniker);
                Marshal.ReleaseComObject(devEnum);
                bool ok = (hr == 0);
                return "{\"ok\":" + (ok ? "true" : "false") + ",\"hr\":\"0x" + hr.ToString("X8") + "\",\"value\":" + readVal + ",\"flags\":" + readFlags + "}";
            }
            Marshal.ReleaseComObject(monikers[0]);
            idx++;
        }
        Marshal.ReleaseComObject(enumMoniker);
        Marshal.ReleaseComObject(devEnum);
        if (op == "list") {
            return "{\"ok\":true,\"devices\":[" + string.Join(",", list) + "]}";
        }
        return "{\"ok\":false,\"error\":\"device_not_found\"}";
    }
}
'@
Add-Type -TypeDefinition $cs -ErrorAction Stop
[Console]::Out.WriteLine('{"ready":true}')
[Console]::Out.Flush()
while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    $line = $line.Trim()
    if ($line -eq 'QUIT') { break }
    if (-not $line) { continue }
    try {
        $req = $line | ConvertFrom-Json
        $op = [string]$req.op
        $path = [string]$req.device_path
        $prop = [string]$req.prop
        $val = if ($null -ne $req.value) { [int]$req.value } else { 0 }
        $fl = if ($null -ne $req.flags) { [int]$req.flags } else { 2 }
        $out = [DShowBridge]::HandleCommand($op, $path, $prop, $val, $fl)
        [Console]::Out.WriteLine($out)
    } catch {
        $msg = ($_.Exception.Message -replace '"', "'" -replace "`r|`n", ' ')
        [Console]::Out.WriteLine('{"ok":false,"error":"' + $msg + '"}')
    }
    [Console]::Out.Flush()
}
"""


def normalize_device_identifier(device_path: str) -> str:
    """
    Convert a DirectShow DevicePath such as
      `\\\\?\\usb#vid_1bcf&pid_2b96&mi_00#6&19739746&0&0000#{65e8773d-...}\\global`
    into the canonical Windows PnP InstanceId lowercase form:
      `usb\\vid_1bcf&pid_2b96&mi_00\\6&19739746&0&0000`
    """
    raw = (device_path or "").strip().lower()
    if raw.startswith("\\\\?\\"):
        raw = raw[4:]
    parts = raw.split("#")
    if len(parts) >= 3:
        return f"{parts[0]}\\{parts[1]}\\{parts[2]}"
    return raw


def extract_vid_pid(device_path: str) -> tuple[Optional[str], Optional[str]]:
    m = re.search(r"vid_([0-9a-f]{4})&pid_([0-9a-f]{4})", (device_path or "").lower())
    if not m:
        return None, None
    return m.group(1).upper(), m.group(2).upper()


class DirectShowBridge:
    """Thread-safe wrapper around the persistent PowerShell DirectShow COM helper."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._proc: Optional[subprocess.Popen[str]] = None

    def _ensure_started(self) -> subprocess.Popen[str]:
        if self._proc is not None and self._proc.poll() is None:
            return self._proc
        self._proc = subprocess.Popen(
            ["powershell", "-NoProfile", "-NonInteractive", "-Command", _PS_HELPER],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            bufsize=1,
        )
        assert self._proc.stdout is not None
        ready_line = self._proc.stdout.readline().strip()
        if not ready_line:
            err = self._proc.stderr.read() if self._proc.stderr else ""
            raise RuntimeError(f"DirectShow bridge failed to start: {err}")
        return self._proc

    def _call(self, payload: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            proc = self._ensure_started()
            assert proc.stdin is not None and proc.stdout is not None
            proc.stdin.write(json.dumps(payload) + "\n")
            proc.stdin.flush()
            resp_line = proc.stdout.readline().strip()
            if not resp_line:
                err = proc.stderr.read() if proc.stderr else ""
                raise RuntimeError(f"DirectShow bridge exited unexpectedly: {err}")
            return json.loads(resp_line)

    def list_physical_devices(self) -> list[dict[str, Any]]:
        resp = self._call({"op": "list"})
        if not resp.get("ok"):
            raise RuntimeError(resp.get("error") or "Unable to enumerate DirectShow devices")
        devices = []
        for dev in resp.get("devices") or []:
            if not dev.get("is_physical"):
                continue  # Explicitly exclude OBS Virtual Camera / software devices
            path = str(dev.get("device_path") or "")
            vid, pid = extract_vid_pid(path)
            devices.append({
                "index": int(dev["index"]),
                "friendly_name": str(dev.get("friendly_name") or ""),
                "device_path": path,
                "device_identifier": normalize_device_identifier(path),
                "vid": vid,
                "pid": pid,
                "controls": dev.get("controls") or {},
            })
        return devices

    def get_control(self, device_path: str, prop: str) -> dict[str, Any]:
        return self._call({"op": "get", "device_path": device_path, "prop": prop})

    def set_control(self, device_path: str, prop: str, value: int, *, flags: int = 2) -> dict[str, Any]:
        return self._call({"op": "set", "device_path": device_path, "prop": prop, "value": int(value), "flags": int(flags)})

    def close(self) -> None:
        with self._lock:
            proc = self._proc
            self._proc = None
        if proc is not None and proc.poll() is None:
            try:
                assert proc.stdin is not None
                proc.stdin.write("QUIT\n")
                proc.stdin.flush()
                proc.wait(timeout=3)
            except Exception:
                proc.kill()
