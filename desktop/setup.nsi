Unicode true
!include "MUI2.nsh"
!include "x64.nsh"
!define APP "TradingAgent"
!define REG "Software\Microsoft\Windows\CurrentVersion\Uninstall\TradingAgent"
Name "TradingAgent 2.0"
OutFile "..\dist\TradingAgent-Setup-2.0.0-x64.exe"
InstallDir "$LOCALAPPDATA\Programs\TradingAgent"
RequestExecutionLevel user
SetCompressor /SOLID lzma
SetCompressorDictSize 16
!define MUI_ICON "..\dist\TradingAgent.ico"
!define MUI_UNICON "..\dist\TradingAgent.ico"
!define MUI_FINISHPAGE_RUN "$INSTDIR\TradingAgent.exe"
!define MUI_FINISHPAGE_RUN_TEXT "打开 TradingAgent"
!define MUI_WELCOMEPAGE_TITLE "安装 TradingAgent"
!define MUI_WELCOMEPAGE_TEXT "安装个人投研看板并创建桌面快捷方式。$\r$\n$\r$\n已内置 TradingAgents 和 Node.js。首次新建分析时，请填写自己的 DeepSeek API Key。$\r$\n$\r$\n报告保存在当前 Windows 用户的本机文件夹中。"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "请使用 64 位 Windows。"
    Abort
  ${EndIf}
FunctionEnd

Section
  SetOutPath "$INSTDIR"
  File /r "..\dist\win-x64\*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$DESKTOP\TradingAgent.lnk" "$INSTDIR\TradingAgent.exe"
  CreateShortcut "$SMPROGRAMS\TradingAgent.lnk" "$INSTDIR\TradingAgent.exe"
  WriteRegStr HKCU "${REG}" "DisplayName" "TradingAgent"
  WriteRegStr HKCU "${REG}" "DisplayVersion" "2.0.0"
  WriteRegStr HKCU "${REG}" "DisplayIcon" "$INSTDIR\TradingAgent.exe"
  WriteRegStr HKCU "${REG}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${REG}" "NoModify" 1
  WriteRegDWORD HKCU "${REG}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  Delete "$DESKTOP\TradingAgent.lnk"
  Delete "$SMPROGRAMS\TradingAgent.lnk"
  DeleteRegKey HKCU "${REG}"
  Delete "$INSTDIR\TradingAgent.exe"
  Delete "$INSTDIR\Microsoft.Web.WebView2.Core.dll"
  Delete "$INSTDIR\Microsoft.Web.WebView2.WinForms.dll"
  Delete "$INSTDIR\WebView2Loader.dll"
  Delete "$INSTDIR\Uninstall.exe"
  Delete "$LOCALAPPDATA\TradingAgent\deepseek.bin"
  IfFileExists "$INSTDIR\app\main.mjs" 0 +2
  RMDir /r "$INSTDIR\app"
  RMDir "$INSTDIR"
SectionEnd
