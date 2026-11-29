!macro customInstall
  ; Permanent public-link helper (Tailscale Funnel). This does not run during
  ; silent install; it gives the user a one-click setup after installation.
  CreateDirectory "$SMPROGRAMS\AST RIX Creator"
  CreateShortCut "$SMPROGRAMS\AST RIX Creator\Setup Internet Link (Tailscale).lnk" \
    "powershell.exe" \
    '-NoExit -ExecutionPolicy Bypass -File "$INSTDIR\resources\app\scripts\setup-tailscale-funnel.ps1"' \
    "$INSTDIR\AST RIX Creator.exe" 0
!macroend

!macro customUnInstall
  Delete "$SMPROGRAMS\AST RIX Creator\Setup Internet Link (Tailscale).lnk"
  RMDir "$SMPROGRAMS\AST RIX Creator"
!macroend
