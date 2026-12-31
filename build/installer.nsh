; Pris automatiquement par electron-builder. A la desinstallation (pas pendant une mise a jour, qui
; passe aussi par le desinstalleur), retire la webcam virtuelle « Klixa Camera » posee par
; l'application : memes cles et meme dossier que desktop/camskin/camera-device.js.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    SetRegView 64
    DeleteRegKey HKCU "Software\Classes\CLSID\{860BB310-5D01-11d0-BD3B-00A0C911CE86}\Instance\Klixa Camera"
    DeleteRegKey HKCU "Software\Classes\CLSID\{3735092E-CADC-4403-8964-4D2C3853C6E6}"
    ReadEnvStr $0 LOCALAPPDATA
    ${if} $0 != ""
      RMDir /r "$0\klixa-camera"
    ${endif}
  ${endif}
!macroend
