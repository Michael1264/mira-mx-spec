; Mira MX Spec: the Windows installer (Inno Setup 6).
;
; Don't compile this by hand: run  node tools\build-installer.mjs  (see the
; README, "Building the installer"). That builds the program, signs it, and
; runs the Inno Setup compiler with:
;   /DAppVersion=x.y.z    the version from package.json
;   /DDemo                for the demo installer (the "Mira MX Spec Demo.exe" build)
;   /DSigned and /Smirasign=...   to sign the installer and its uninstaller
;
; The installer puts the program, the sample files and the license in
; Program Files (or, if the customer chooses "Only for me", in their own
; programs folder), adds Start-menu shortcuts and an uninstaller, and leaves
; the customer's license and settings (%APPDATA%\Mira MX Spec) alone, so
; reinstalling or updating keeps them.

#ifndef AppVersion
  #define AppVersion "1.0.0"
#endif

#ifdef Demo
  #define AppName "Mira MX Spec Demo"
  ; The demo has its own id, so it installs beside the full version
  #define AppId "{{F2E3B83F-768F-4758-9352-FE164206E09B}"
#else
  #define AppName "Mira MX Spec"
  ; Never change this id: Windows uses it to recognize updates of this program
  #define AppId "{{5781B38B-FFFF-4FBB-8028-27FD77F02850}"
#endif
#define AppExe AppName + ".exe"
#define Dist "..\..\dist"

[Setup]
AppId={#AppId}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
AppPublisher=Mirametrics, Inc.
AppPublisherURL=https://www.mirametrics.com/
AppSupportURL=https://www.mirametrics.com/
AppCopyright=Copyright © 2026 Mirametrics, Inc.
VersionInfoVersion={#AppVersion}
VersionInfoCompany=Mirametrics, Inc.
VersionInfoProductName={#AppName}
VersionInfoDescription={#AppName} Setup
DefaultDirName={autopf}\{#AppName}
DefaultGroupName={#AppName}
DisableProgramGroupPage=yes
LicenseFile=..\..\LICENSE.txt
SetupIconFile=mira.ico
UninstallDisplayIcon={app}\{#AppExe}
UninstallDisplayName={#AppName}
; 64-bit Windows 10 or later
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
; Installs for everyone (Program Files); the customer can choose "Only for me" instead
PrivilegesRequired=admin
PrivilegesRequiredOverridesAllowed=dialog
WizardStyle=modern
Compression=lzma2/max
SolidCompression=yes
; Close a running Mira MX Spec before replacing or removing it
CloseApplications=yes
RestartApplications=no
OutputDir={#Dist}
OutputBaseFilename={#AppName} Setup {#AppVersion}
#ifdef Signed
SignTool=mirasign
SignedUninstaller=yes
#endif

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[Files]
Source: "{#Dist}\{#AppExe}"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\LICENSE.txt"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#Dist}\NOTICES.txt"; DestDir: "{app}"; Flags: ignoreversion
; Mira MX Spec looks for the samples in a "samples" folder next to the program
Source: "{#Dist}\samples\*"; DestDir: "{app}\samples"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\{#AppName}"; Filename: "{app}\{#AppExe}"
Name: "{group}\Sample Spectra"; Filename: "{app}\samples"
Name: "{group}\{cm:UninstallProgram,{#AppName}}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#AppExe}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#AppExe}"; Description: "{cm:LaunchProgram,{#AppName}}"; Flags: nowait postinstall skipifsilent
