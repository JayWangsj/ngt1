var
  UninstallHelper, UninstallId: String;
  UninstallStarted, UninstallFinished, UninstallPreparing: Boolean;
  UninstallStartTick, UninstallPhaseTick: Int64;
  UninstallOriginalProc: LongInt;
  UninstallStage, UninstallElapsed, UninstallDescription: TNewStaticText;

function SetTimer(Wnd: HWND; Id, Interval: LongWord; Callback: LongInt): LongWord;
  external 'SetTimer@user32.dll stdcall';
function KillTimer(Wnd: HWND; Id: LongWord): BOOL;
  external 'KillTimer@user32.dll stdcall';

function NewUninstallOperationId: String;
begin
  Result := 'uninstall-' + GetDateTimeString('yyyymmddhhnnss', #0, #0) + '-' + IntToStr(GetTickCount64);
end;

function UninstallPhaseText(const Phase: String): String;
begin
  if Phase = 'uninstall_recovery' then Result := UiText('检查恢复状态', 'Verifica del ripristino', 'Checking recovery state')
  else if Phase = 'uninstall_check_updates' then Result := UiText('检查更新任务', 'Verifica aggiornamenti', 'Checking update tasks')
  else if Phase = 'uninstall_close_window' then Result := UiText('关闭业务窗口', 'Chiusura della finestra', 'Closing the application window')
  else if Phase = 'uninstall_stop_runtime' then Result := UiText('停止应用和数据库', 'Arresto applicazione e database', 'Stopping application and database')
  else if Phase = 'uninstall_remove_registration' then Result := UiText('清理启动注册', 'Rimozione avvio automatico', 'Removing startup registration')
  else Result := UiText('删除程序文件', 'Rimozione dei file del programma', 'Removing program files');
end;

procedure UpdateUninstallDisplay;
var S: AnsiString; Fields, Id, Phase: String;
begin
  if not UninstallStarted then Exit;
  if UninstallPreparing and LoadStringFromFile(ProgressPath, S) then
  begin
    Fields := S;
    if TakeField(Fields) = 'NGT_PROGRESS' then
    begin
      Id := TakeField(Fields); Phase := TakeField(Fields);
      if (Id = UninstallId) and (Phase <> CurrentPhase) then
      begin
        ResetBrandProgress;
        CurrentPhase := Phase;
        UninstallPhaseTick := GetTickCount64;
        UninstallStage.Caption := UninstallPhaseText(Phase);
      end;
    end;
  end;
  UninstallElapsed.Caption := UiText('总耗时 ', 'Tempo totale ', 'Elapsed ') +
    ElapsedText((GetTickCount64 - UninstallStartTick) div 1000) + '   ·   ' +
    UiText('本阶段 ', 'Fase ', 'Stage ') + ElapsedText((GetTickCount64 - UninstallPhaseTick) div 1000);
  if not UninstallPreparing then
  begin
    if UninstallProgressForm.ProgressBar.Position > 0 then
      SetBrandProgress(UninstallProgressForm.ProgressBar.Position, UninstallProgressForm.ProgressBar.Max)
    else SetBrandProgressActive;
  end;
  AnimateBrandProgress;
end;

function UninstallWindowProc(Wnd: HWND; Msg: UINT; WParam: LongWord; LParam: LongInt): LongInt;
var Item: TButtonDrawItem;
begin
  if (Msg = $0010) and UninstallStarted and not UninstallFinished then begin Result := 0; Exit; end;
  if Msg = $0113 then UpdateUninstallDisplay;
  if Msg = $002B then
  begin
    ReadDrawItem(Item, LParam, SizeOf(Item));
    if Item.Window = UninstallProgressForm.CancelButton.Handle then
    begin
      DrawBrandButton(UninstallProgressForm.CancelButton, Item.DC, Item.Bounds, False, Item.State, clWhite);
      Result := 1; Exit;
    end;
  end;
  Result := CallWindowProc(UninstallOriginalProc, Wnd, Msg, WParam, LParam);
end;

function InitializeUninstall(): Boolean;
var ManagerPath, InstallRoot: String;
begin
  Result := False;
  InstallRoot := ExpandConstant('{localappdata}\NGTManager');
  ManagerPath := InstallRoot + '\tools\NGTManager.exe';
  if not FileExists(ManagerPath) then
  begin
    if not UninstallSilent then MsgBox(UiText('管理器缺失，请先修复安装。业务数据已保留。',
      'Gestore mancante. Ripara l''installazione; i dati sono conservati.',
      'Manager missing. Repair the installation first; business data was preserved.'), mbError, MB_OK);
    Exit;
  end;
  UninstallId := NewUninstallOperationId;
  UninstallHelper := ExpandConstant('{tmp}\NGTManager-uninstall.exe');
  if not FileCopy(ManagerPath, UninstallHelper, False) then Exit;
  if GetSHA256OfFile(ManagerPath) <> GetSHA256OfFile(UninstallHelper) then Exit;
  Result := True;
end;

procedure InitializeUninstallProgressForm;
var Rail: TPanel; Logo, RailImage: TBitmapImage; Product, Version, Eyebrow: TNewStaticText; Asset: String;
begin
  UninstallProgressForm.ClientWidth := ScaleX(680);
  UninstallProgressForm.ClientHeight := ScaleY(350);
  UninstallProgressForm.Color := clWhite;
  UninstallProgressForm.Font.Name := 'Segoe UI';
  UninstallProgressForm.Font.Size := 10;
  UninstallProgressForm.PageNameLabel.Visible := False;
  UninstallProgressForm.PageDescriptionLabel.Visible := False;
  UninstallProgressForm.StatusLabel.Visible := False;
  UninstallProgressForm.ProgressBar.Visible := False;
  UninstallProgressForm.CancelButton.SetBounds(ScaleX(556), ScaleY(304), ScaleX(104), ScaleY(32));
  UseBrandButton(UninstallProgressForm.CancelButton);
  Rail := TPanel.Create(UninstallProgressForm); Rail.Parent := UninstallProgressForm;
  Rail.SetBounds(0, 0, ScaleX(200), ScaleY(350)); Rail.BevelOuter := bvNone; Rail.Color := $00F7FAFB;
  RailImage := TBitmapImage.Create(UninstallProgressForm); RailImage.Parent := Rail;
  RailImage.SetBounds(0, 0, Rail.Width, Rail.Height); RailImage.Stretch := True;
  Asset := ExpandConstant('{localappdata}\NGTManager\assets\uninstall-rail.bmp');
  if FileExists(Asset) then RailImage.Bitmap.LoadFromFile(Asset);
  Logo := TBitmapImage.Create(UninstallProgressForm); Logo.Parent := Rail;
  Logo.SetBounds(ScaleX(28), ScaleY(38), ScaleX(80), ScaleY(80)); Logo.Stretch := True;
  Asset := ExpandConstant('{localappdata}\NGTManager\assets\uninstall-brand.bmp');
  if FileExists(Asset) then Logo.Bitmap.LoadFromFile(Asset);
  Product := TNewStaticText.Create(UninstallProgressForm); Product.Parent := Rail;
  Product.SetBounds(ScaleX(22), ScaleY(144), ScaleX(176), ScaleY(32)); Product.Font.Size := 19; Product.Font.Style := [fsBold]; Product.Caption := 'NGTManager';
  Version := TNewStaticText.Create(UninstallProgressForm); Version.Parent := Rail;
  Version.SetBounds(ScaleX(24), ScaleY(184), ScaleX(160), ScaleY(24)); Version.Caption := 'v{#AppVersion}'; Version.Font.Color := $00576D70;
  Eyebrow := TNewStaticText.Create(UninstallProgressForm); Eyebrow.Parent := UninstallProgressForm;
  Eyebrow.SetBounds(ScaleX(228), ScaleY(30), ScaleX(412), ScaleY(24)); Eyebrow.Font.Color := $0000789A;
  Eyebrow.Caption := UiText('卸载 NGTManager', 'Disinstallazione NGTManager', 'Uninstall NGTManager');
  UninstallStage := TNewStaticText.Create(UninstallProgressForm); UninstallStage.Parent := UninstallProgressForm;
  UninstallStage.SetBounds(ScaleX(228), ScaleY(70), ScaleX(412), ScaleY(64)); UninstallStage.AutoSize := False;
  UninstallStage.WordWrap := True; UninstallStage.Font.Size := 19; UninstallStage.Font.Style := [fsBold];
  UninstallStage.Caption := UiText('正在准备卸载', 'Preparazione della disinstallazione', 'Preparing to uninstall');
  UninstallDescription := TNewStaticText.Create(UninstallProgressForm); UninstallDescription.Parent := UninstallProgressForm;
  UninstallDescription.SetBounds(ScaleX(228), ScaleY(144), ScaleX(412), ScaleY(54)); UninstallDescription.AutoSize := False; UninstallDescription.WordWrap := True;
  UninstallDescription.Font.Color := $00576D70;
  UninstallDescription.Caption := UiText('仅移除程序文件。业务数据、备份和诊断报告将保留。',
    'Verranno rimossi solo i programmi. Dati, backup e diagnostica saranno conservati.',
    'Program files will be removed. Business data, backups and diagnostics will be retained.');
  BrandProgressTrack := TPanel.Create(UninstallProgressForm); BrandProgressTrack.Parent := UninstallProgressForm;
  BrandProgressTrack.SetBounds(ScaleX(228), ScaleY(220), ScaleX(412), ScaleY(8)); BrandProgressTrack.BevelOuter := bvNone; BrandProgressTrack.Color := $00E9E7E1;
  BrandProgressFill := TPanel.Create(UninstallProgressForm); BrandProgressFill.Parent := BrandProgressTrack;
  BrandProgressFill.BevelOuter := bvNone; BrandProgressFill.Color := $002DC6F4;
  ApplyRoundedCard(BrandProgressTrack);
  UninstallElapsed := TNewStaticText.Create(UninstallProgressForm); UninstallElapsed.Parent := UninstallProgressForm;
  UninstallElapsed.SetBounds(ScaleX(228), ScaleY(242), ScaleX(412), ScaleY(40)); UninstallElapsed.AutoSize := False; UninstallElapsed.WordWrap := True;
  UninstallElapsed.Font.Color := $00576D70;
  ActiveBrandPage := wpInstalling;
  UninstallOriginalProc := GetWindowLong(UninstallProgressForm.Handle, -4);
  SetWindowLong(UninstallProgressForm.Handle, -4, CreateCallback(@UninstallWindowProc));
  SetTimer(UninstallProgressForm.Handle, 1, 100, 0);
  FitDesktopWindow(UninstallProgressForm.Handle);
end;

procedure RunUninstallPreparation;
var Parameters, PidText, ResultText: String; AnsiPid, AnsiResult: AnsiString; Process: THandle; Code: Integer; Deadline: Int64;
begin
  UninstallStarted := True; UninstallPreparing := True;
  UninstallStartTick := GetTickCount64; UninstallPhaseTick := UninstallStartTick;
  UninstallProgressForm.CancelButton.Enabled := False;
  ResultPath := ExpandConstant('{tmp}\NGTManager-setup-result-' + UninstallId + '.txt');
  ProgressPath := ExpandConstant('{tmp}\NGTManager-setup-progress-' + UninstallId + '.txt');
  ProcessIdPath := ExpandConstant('{tmp}\NGTManager-setup-process-' + UninstallId + '.pid');
  ResetBrandProgress;
  Parameters := 'uninstall ' + UninstallId + ' --result-file "' + ResultPath + '" --progress-file "' + ProgressPath + '" --process-id-file "' + ProcessIdPath + '"';
  if not Exec(UninstallHelper, Parameters, ExpandConstant('{tmp}'), SW_HIDE, ewNoWait, Code) then
    RaiseException(UiText('无法启动安全卸载。程序文件尚未删除。', 'Impossibile avviare la disinstallazione sicura.', 'Unable to start safe uninstallation. Program files were not removed.'));
  Deadline := GetTickCount64 + 10000;
  while (not FileExists(ProcessIdPath)) and (GetTickCount64 < Deadline) do begin ProcessWizardMessages; Sleep(50); end;
  if not LoadStringFromFile(ProcessIdPath, AnsiPid) then RaiseException('Uninstall manager process identity was not received. Program files were preserved.');
  Process := OpenProcess($00101000, False, StrToIntDef(Trim(AnsiPid), 0));
  if Process = 0 then RaiseException('Unable to verify uninstall manager process. Program files were preserved.');
  try
    while WaitForSingleObject(Process, 100) = $00000102 do ProcessWizardMessages;
  finally CloseHandle(Process); end;
  if not LoadStringFromFile(ResultPath, AnsiResult) then RaiseException('Uninstall result unavailable. Program files were preserved.');
  ResultText := AnsiResult;
  if Copy(ResultText, 1, 8) <> 'SUCCESS' + #10 then RaiseException(UiText('安全停止未完成，程序文件已保留。', 'Arresto sicuro non riuscito; file conservati.', 'Safe shutdown did not finish; program files were preserved.') + #13#10 + ResultText);
  ResetBrandProgress;
  UninstallPreparing := False; CurrentPhase := 'removing_program_files';
  UninstallPhaseTick := GetTickCount64; UninstallStage.Caption := UninstallPhaseText('removing_program_files');
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var Code: Integer; Outcome: String;
begin
  if CurUninstallStep = usUninstall then RunUninstallPreparation;
  if CurUninstallStep = usPostUninstall then
  begin
    Outcome := 'complete';
    if not ExecAndLogOutput(UninstallHelper, 'record-uninstall-result ' + UninstallId + ' ' + Outcome,
      ExpandConstant('{tmp}'), SW_HIDE, ewWaitUntilTerminated, Code, nil) or (Code <> 0) then
      RaiseException(UiText('卸载收尾未完成，数据和备份已保留。请重新运行安装器修复程序。',
        'Disinstallazione incompleta; dati e backup conservati. Esegui nuovamente il programma di installazione.',
        'Uninstallation is incomplete. Data and backups were preserved. Rerun the installer to repair the program.'));
    UninstallFinished := True; StopBrandProgress(True);
  end;
end;

procedure DeinitializeUninstall;
var Code: Integer;
begin
  if UninstallStarted and not UninstallFinished and FileExists(UninstallHelper) then
    ExecAndLogOutput(UninstallHelper, 'record-uninstall-result ' + UninstallId + ' incomplete', ExpandConstant('{tmp}'), SW_HIDE, ewWaitUntilTerminated, Code, nil);
  if UninstallOriginalProc <> 0 then
  begin
    KillTimer(UninstallProgressForm.Handle, 1);
    SetWindowLong(UninstallProgressForm.Handle, -4, UninstallOriginalProc);
    UninstallOriginalProc := 0;
  end;
end;
