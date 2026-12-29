' launch-hub.vbs — starts Local Project Hub without a CMD window and opens it.
'
' Double-click this file. It reads the port from config.json next to this
' script, starts the server only when /api/health is not answering yet, waits
' up to 20 seconds, then opens the app in Edge (--app) or the default browser.
' The server is started with --exit-on-idle: once the last hub window closes,
' its presence stream drops and the server stops itself (TECH_SPEC §9).

Option Explicit

Const DEFAULT_PORT = 4173
Const READY_TIMEOUT_SECONDS = 20
Const POLL_MS = 250
Const HEALTH_MARKER = "local-project-hub"

Dim sh, fso, appDir, port, url, i, edge, exe

Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

' The app folder is wherever this script sits, so the whole folder can be moved.
appDir = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = appDir

port = ReadPort(appDir)
url = "http://localhost:" & port

If Not IsHealthy(port) Then
  LaunchServer appDir

  ' Poll until the health endpoint answers or the time budget runs out.
  Dim started
  started = Now
  Do While DateDiff("s", started, Now) < READY_TIMEOUT_SECONDS
    If IsHealthy(port) Then Exit Do
    WScript.Sleep POLL_MS
  Loop
End If

If Not IsHealthy(port) Then
  MsgBox "The server did not start within " & READY_TIMEOUT_SECONDS & _
    " seconds. See hub.log in the app folder for details.", 16, "Local Project Hub"
  WScript.Quit 1
End If

' Edge in app mode gives a window without tabs or an address bar. Fall back to
' the default browser when no Edge installation is found.
exe = FindEdge(fso)
If exe <> "" Then
  sh.Run Quote(exe) & " --app=" & url, 1, False
Else
  sh.Run url, 1, False
End If
WScript.Quit 0

' --- helpers ---------------------------------------------------------------

' config.json is not parsed as JSON here: VBScript has no JSON parser, so the
' top-level "port" value is matched as text, tolerating any whitespace or line
' breaks around the key and colon. A missing or unusable value means the
' default port, which is also what the server uses.
Function ReadPort(dir)
  Dim file, text, re, matches
  ReadPort = DEFAULT_PORT
  file = fso.BuildPath(dir, "config.json")
  If Not fso.FileExists(file) Then Exit Function

  On Error Resume Next
  Set text = fso.OpenTextFile(file, 1)
  If Err.Number <> 0 Then
    Err.Clear
    Exit Function
  End If
  Dim raw
  raw = text.ReadAll
  text.Close
  On Error GoTo 0

  Set re = New RegExp
  re.Pattern = """port""\s*:\s*(\d+)"
  re.Global = False
  Set matches = re.Execute(raw)
  If matches.Count = 0 Then Exit Function

  Dim digits, value
  digits = matches(0).SubMatches(0)
  If Len(digits) > 5 Then Exit Function
  value = CLng(digits)
  If value >= 1024 And value <= 65535 Then ReadPort = value
End Function

' 200 with the app marker in the body means the hub itself is listening on
' this port; anything else (refused, other program, error) means "not ready".
Function IsHealthy(p)
  Dim http, ok
  ok = False
  On Error Resume Next
  Set http = CreateObject("MSXML2.ServerXMLHTTP.6.0")
  If Err.Number <> 0 Then
    Err.Clear
    Set http = CreateObject("WinHttp.WinHttpRequest.5.1")
    If Err.Number <> 0 Then
      Err.Clear
      IsHealthy = False
      Exit Function
    End If
  End If
  http.setTimeouts 500, 500, 500, 500
  http.open "GET", "http://127.0.0.1:" & p & "/api/health", False
  http.send
  If Err.Number = 0 Then
    If http.status = 200 Then
      If InStr(http.responseText, HEALTH_MARKER) > 0 Then ok = True
    End If
  End If
  Err.Clear
  On Error GoTo 0
  IsHealthy = ok
End Function

' Runs node with a hidden console window (style 0). cmd is used only to merge
' stdout and stderr into hub.log; the path arguments are quoted because the
' app folder may contain spaces or ampersands. --exit-on-idle lets the server
' stop after the last hub window closed, which is what makes closing the
' shortcut window end the background process too.
Sub LaunchServer(dir)
  Dim logPath, cmd
  logPath = fso.BuildPath(dir, "hub.log")
  cmd = "cmd /c " & Quote(Quote("node") & " " & Quote(fso.BuildPath(dir, "server\index.js")) & _
    " --exit-on-idle > " & Quote(logPath) & " 2>&1")
  sh.Run cmd, 0, False
End Sub

Function FindEdge(fsoRef)
  Dim roots, root, candidate
  FindEdge = ""
  roots = Array("%ProgramFiles(x86)%", "%ProgramFiles%", "%LOCALAPPDATA%")
  For Each root In roots
    root = sh.ExpandEnvironmentStrings(root)
    If root <> "" And InStr(root, "%") = 0 Then
      candidate = fsoRef.BuildPath(root, "Microsoft\Edge\Application\msedge.exe")
      If fsoRef.FileExists(candidate) Then
        FindEdge = candidate
        Exit Function
      End If
    End If
  Next
End Function

Function Quote(s)
  Quote = Chr(34) & s & Chr(34)
End Function
