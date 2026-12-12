!include "nsDialogs.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"

!ifndef BUILD_UNINSTALLER
Var FoliopairDataDirectory
Var FoliopairDirectoryInput

!macro customPageAfterChangeDir
  Page custom FoliopairDirectoryPage FoliopairDirectoryNext
!macroend

!macro customHeader
Function FoliopairDirectoryPage
  ${If} ${isUpdated}
    Abort
  ${EndIf}
  SetShellVarContext current
  StrCpy $0 "$APPDATA\Foliopair"
  StrCpy $1 "$LOCALAPPDATA\Foliopair\data-dir.txt"
  StrCpy $2 "$APPDATA\PaperFlow\paperflow.sqlite"
  ${If} $installMode == "all"
    SetShellVarContext all
  ${EndIf}
  ${If} ${FileExists} "$1"
  ${OrIf} ${FileExists} "$2"
  ${OrIf} ${FileExists} "$0\paperflow.sqlite"
  ${OrIf} ${FileExists} "$0\foliopair.sqlite"
    StrCpy $FoliopairDataDirectory ""
    Abort
  ${EndIf}
  ${If} $FoliopairDataDirectory == ""
    StrCpy $FoliopairDataDirectory "$0"
  ${EndIf}

  !insertmacro MUI_HEADER_TEXT "选择文献与数据存放位置" "PDF、文献库、阅读记录和设置将保存到此目录。"
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == "error"
    Abort
  ${EndIf}
  ${NSD_CreateLabel} 0 8u 100% 24u "使用一个空文件夹。可在 Foliopair 的「应用设置 → 数据存储」中迁移。"
  Pop $0
  ${NSD_CreateDirRequest} 0 38u 76% 14u "$FoliopairDataDirectory"
  Pop $FoliopairDirectoryInput
  ${NSD_CreateBrowseButton} 78% 37u 22% 16u "浏览…"
  Pop $0
  ${NSD_OnClick} $0 FoliopairBrowseDirectory
  nsDialogs::Show
FunctionEnd

Function FoliopairBrowseDirectory
  Pop $0
  ${NSD_GetText} $FoliopairDirectoryInput $0
  nsDialogs::SelectFolderDialog "选择文献与数据存放位置" "$0"
  Pop $0
  ${If} $0 != "error"
    ${NSD_SetText} $FoliopairDirectoryInput "$0"
  ${EndIf}
FunctionEnd

Function FoliopairDirectoryNext
  ${NSD_GetText} $FoliopairDirectoryInput $0
  StrCpy $1 "$0" 2 1
  ${If} $1 != ":\"
    MessageBox MB_ICONEXCLAMATION "请选择本机磁盘上的绝对路径。"
    Abort
  ${EndIf}
  GetFullPathName $0 "$0"
  ${GetRoot} "$0" $1
  StrCpy $2 "$1\"
  StrLen $3 "$0"
  ${If} $0 == $1
  ${OrIf} $0 == $2
  ${OrIf} $3 > 240
    MessageBox MB_ICONEXCLAMATION "请选择本机磁盘中的文件夹。"
    Abort
  ${EndIf}
  GetFullPathName $1 "$INSTDIR"
  SetShellVarContext current
  StrCpy $2 "$LOCALAPPDATA\Foliopair"
  ${If} $installMode == "all"
    SetShellVarContext all
  ${EndIf}
  System::Call 'shlwapi::PathIsPrefixW(w r1, w r0)i.r3'
  System::Call 'shlwapi::PathIsPrefixW(w r0, w r1)i.r4'
  System::Call 'shlwapi::PathIsPrefixW(w r2, w r0)i.r5'
  System::Call 'shlwapi::PathIsPrefixW(w r0, w r2)i.r6'
  ${If} $3 != 0
  ${OrIf} $4 != 0
  ${OrIf} $5 != 0
  ${OrIf} $6 != 0
    MessageBox MB_ICONEXCLAMATION "请将数据存放在与程序安装位置分开的文件夹。"
    Abort
  ${EndIf}
  ClearErrors
  CreateDirectory "$0"
  ${If} ${Errors}
    MessageBox MB_ICONEXCLAMATION "无法创建数据目录，请选择可写入的文件夹。"
    Abort
  ${EndIf}
  System::Call 'kernel32::GetFileAttributesW(w r0)i.r1'
  IntOp $2 $1 & 0x400
  System::Call 'shlwapi::PathIsDirectoryEmptyW(w r0)i.r3'
  ${If} $2 != 0
  ${OrIf} $3 == 0
    MessageBox MB_ICONEXCLAMATION "请选择一个空文件夹。"
    Abort
  ${EndIf}
  ClearErrors
  GetTempFileName $1 "$0"
  ${If} ${Errors}
    MessageBox MB_ICONEXCLAMATION "无法写入数据目录。"
    Abort
  ${EndIf}
  Delete "$1"
  StrCpy $FoliopairDataDirectory "$0"
FunctionEnd
!macroend

!macro customInstall
  SetShellVarContext current
  !ifdef APP_INSTALLER_STORE_FILE
    ; 更新使用校验后的完整安装包，无需保留 NSIS 为差分更新复制的副本。
    Delete "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}"
  !endif
  ${If} $FoliopairDataDirectory != ""
  ${AndIfNot} ${FileExists} "$LOCALAPPDATA\Foliopair\data-dir.txt"
    ClearErrors
    CreateDirectory "$LOCALAPPDATA\Foliopair"
    GetTempFileName $0 "$LOCALAPPDATA\Foliopair"
    ${IfNot} ${Errors}
      FileOpen $1 "$0" w
      ${IfNot} ${Errors}
        FileWriteUTF16LE /BOM $1 "$FoliopairDataDirectory"
        FileClose $1
        ${IfNot} ${Errors}
          Rename "$0" "$LOCALAPPDATA\Foliopair\data-dir.txt"
        ${EndIf}
      ${EndIf}
      Delete "$0"
    ${EndIf}
    ${IfNot} ${FileExists} "$LOCALAPPDATA\Foliopair\data-dir.txt"
      MessageBox MB_ICONEXCLAMATION "无法保存所选数据目录。首次启动后可在「应用设置 → 数据存储」中修改。" /SD IDOK
    ${EndIf}
  ${EndIf}
  ${If} $installMode == "all"
    SetShellVarContext all
  ${EndIf}
!macroend
!endif
