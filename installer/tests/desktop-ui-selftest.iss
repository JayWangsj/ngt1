{ Compiled only with /DDesktopUiTest; exits before any installation transaction. }
procedure FinishUiTest(Code: Integer);
  external 'ExitProcess@kernel32.dll stdcall';

procedure CheckUi(Condition: Boolean; const Message: String);
begin
  if not Condition then RaiseException(Message);
end;

function GetWindowRgn(Wnd: HWND; Rgn: THandle): Integer;
  external 'GetWindowRgn@user32.dll stdcall';
function PointInRegion(Rgn: THandle; X, Y: Integer): BOOL;
  external 'PtInRegion@gdi32.dll stdcall';
function UiShowWindow(Wnd: HWND; Command: Integer): BOOL;
  external 'ShowWindow@user32.dll stdcall';
function UiGetDC(Wnd: HWND): THandle;
  external 'GetDC@user32.dll stdcall';
function UiReleaseDC(Wnd: HWND; DC: THandle): Integer;
  external 'ReleaseDC@user32.dll stdcall';
function UiCreateDC(DC: THandle): THandle;
  external 'CreateCompatibleDC@gdi32.dll stdcall';
function UiCreateBitmap(DC: THandle; W, H: Integer): THandle;
  external 'CreateCompatibleBitmap@gdi32.dll stdcall';
function UiDeleteDC(DC: THandle): BOOL;
  external 'DeleteDC@gdi32.dll stdcall';
function UiGetPixel(DC: THandle; X, Y: Integer): Cardinal;
  external 'GetPixel@gdi32.dll stdcall';

procedure CheckProgressPixels(ExpectFill: Boolean);
var
  Screen, DC, Bitmap, OldBitmap: THandle;
  X, Filled: Integer;
begin
  Screen := UiGetDC(0);
  DC := UiCreateDC(Screen);
  Bitmap := UiCreateBitmap(Screen, BrandProgressTrack.ClientWidth, BrandProgressTrack.ClientHeight);
  OldBitmap := SelectObject(DC, Bitmap);
  try
    SendMessage(BrandProgressTrack.Handle, $0318, DC, $000C);
    if BrandProgressFill.Visible then
      SendMessage(BrandProgressFill.Handle, $0318, DC, $000C);
    Filled := 0;
    for X := 0 to BrandProgressTrack.ClientWidth - 1 do
      if UiGetPixel(DC, X, BrandProgressTrack.ClientHeight div 2) = $002DC6F4 then Filled := Filled + 1;
    if ExpectFill then CheckUi(Filled > 0, 'Valid measured progress has no painted fill')
    else CheckUi(Filled = 0, 'Unmeasured progress paints a fixed initial fill');
  finally
    SelectObject(DC, OldBitmap);
    DeleteObject(Bitmap);
    UiDeleteDC(DC);
    UiReleaseDC(0, Screen);
  end;
end;

procedure CheckExtractionMetrics;
var
  SavedAttemptTick, SavedExtractionTick: Int64;
  SavedCount: Integer;
  SavedPhase: String;
begin
  SavedAttemptTick := AttemptStartTick;
  SavedExtractionTick := ExtractionStartTick;
  SavedCount := ExtractedFileCount;
  SavedPhase := CurrentPhase;
  ActiveBrandPage := wpInstalling;
  ResetBrandProgress;
  AttemptStartTick := GetTickCount64 - 12000;
  ExtractionStartTick := GetTickCount64 - 7000;
  ExtractedFileCount := 0;
  CurrentPhase := 'package_extraction';
  RecordExtractedFile;
  RecordExtractedFile;
  CurInstallProgressChanged(1, 100);
  CheckUi(InstallFilesValue.Caption = '2', 'Extraction does not count completed files');
  CheckUi(InstallTotalValue.Caption = '00:12', 'Extraction total elapsed time is frozen');
  CheckUi(InstallPhaseValue.Caption = '00:07', 'Extraction phase elapsed time is frozen');
  AttemptStartTick := GetTickCount64 - 15000;
  ExtractionStartTick := GetTickCount64 - 10000;
  CurInstallProgressChanged(2, 100);
  CheckUi(InstallFilesValue.Caption = '2', 'Progress callback invents an extracted file count');
  CheckUi(InstallTotalValue.Caption = '00:15', 'Extraction callback does not refresh elapsed time');
  CheckUi(InstallPhaseValue.Caption = '00:10', 'Extraction callback does not refresh phase time');
  AttemptStartTick := SavedAttemptTick;
  ExtractionStartTick := SavedExtractionTick;
  ExtractedFileCount := SavedCount;
  CurrentPhase := SavedPhase;
end;

procedure CheckTemporaryPackageExtraction;
var
  Files: TArrayOfString;
  Index: Integer;
begin
  ExtractTemporaryFile('ngt-extraction-files.txt');
  CheckUi(LoadStringsFromFile(ExpandConstant('{tmp}\ngt-extraction-files.txt'), Files), 'Cannot read extraction inventory');
  CheckUi(GetArrayLength(Files) = 2, 'Unexpected fixture extraction inventory');
  for Index := 0 to GetArrayLength(Files) - 1 do
  begin
    CheckUi(ExtractTemporaryFiles('{tmp}\ngt-package\' + Files[Index]) = 1, 'Package extraction did not match exactly one file');
    CheckUi(FileExists(ExpandConstant('{tmp}\ngt-package\') + Files[Index]), 'Extracted package file is missing');
  end;
end;

procedure CheckProgressTransitions;
var
  Tick: Int64;
  WidthBefore, PositionBefore, Sample, CyclesBefore: Integer;
  SavedResultPath: String;
begin
  SavedResultPath := ResultPath;
  PrepareSucceeded := False;
  PostInstallReached := False;
  CheckUi(GetCustomSetupExitCode <> 0, 'Uncommitted core reports setup success');
  PrepareSucceeded := True;
  CheckUi(GetCustomSetupExitCode <> 0, 'Incomplete registration reports setup success');
  PostInstallReached := True;
  CheckUi(GetCustomSetupExitCode = 0, 'Committed and registered setup reports failure');
  PrepareSucceeded := False;
  PostInstallReached := False;
  ResultPath := ExpandConstant('{tmp}\cancel-result-test.txt');
  SaveStringToFile(ResultPath, 'CANCELLED' + #13#10 + 'Safely stopped', False);
  CheckUi(ManagerResultCancelled and (not ManagerResultSucceeded), 'Safe cancellation is classified as failure or success');
  SaveStringToFile(ResultPath, 'ERROR' + #13#10 + 'Recovery failed after cancellation', False);
  CheckUi(not ManagerResultCancelled, 'Recovery failure is hidden as cancellation');
  DeleteFile(ResultPath);
  ResultPath := SavedResultPath;
  ActiveBrandPage := wpReady;
  ResetBrandProgress;
  CheckUi((BrandProgressPosition = 0) and (BrandProgressFill.Width = 0) and
    (not BrandProgressFill.Visible), 'Ready page retains a stale progress block');
  CheckProgressPixels(False);
  ActiveBrandPage := wpInstalling;
  ResetBrandProgress;
  CheckUi(BrandProgressFill.Visible, 'Installation activity begins with a blank track');
  CheckProgressPixels(True);
  CurInstallProgressChanged(0, 100);
  CheckUi(BrandProgressDeterminate and (BrandProgressPosition = 0) and
    (not BrandProgressFill.Visible), 'First zero callback exposes a progress block');
  CurInstallProgressChanged(25, 100);
  CheckUi(BrandProgressPosition = 250, 'Extraction does not use real progress');
  CheckProgressPixels(True);
  CurInstallProgressChanged(10, 100);
  CheckUi(BrandProgressPosition = 250, 'Extraction moves backwards');
  SetBrandProgressActive;
  CheckUi(BrandProgressFill.Visible and (BrandProgressFill.Width = BrandProgressTrack.ClientWidth div 4),
    'Mode switch must show the activity segment');
  for Sample := 0 to 200 do
  begin
    BrandProgressAnimationTick := GetTickCount64 - Sample * 60;
    AnimateBrandProgress;
    CheckUi(BrandProgressFill.Visible and (BrandProgressFill.Left >= 0) and
      (BrandProgressFill.Left + BrandProgressFill.Width <= BrandProgressTrack.ClientWidth),
      'Activity segment disappears or leaves the track during repeated cycles');
  end;
  for Sample := 1 to 3 do
  begin
    BrandProgressEndTick := 0;
    BrandProgressAnimationTick := GetTickCount64 - 600000;
    AnimateBrandProgress;
    CheckUi(BrandProgressFill.Left + BrandProgressFill.Width = BrandProgressTrack.ClientWidth,
      'Activity cycle restarts before reaching the right edge');
    CheckUi(BrandProgressEndTick > 0, 'Activity endpoint was not recorded');
    AnimateBrandProgress;
    CheckUi(BrandProgressFill.Left + BrandProgressFill.Width = BrandProgressTrack.ClientWidth,
      'Activity endpoint is not held visibly before restarting');
    BrandProgressEndTick := GetTickCount64 - 101;
    AnimateBrandProgress;
    CheckUi(BrandProgressFill.Left = 0, 'Next activity cycle does not restart at the left edge');
  end;
  BrandProgressAnimationTick := GetTickCount64 - 600;
  Tick := BrandProgressAnimationTick;
  AnimateBrandProgress;
  CheckUi(BrandProgressFill.Width > 0, 'Delayed activity progress was not drawn');
  SetBrandProgressActive;
  CheckUi(Tick = BrandProgressAnimationTick, 'Repeated activity update resets its clock');
  SetBrandProgress(0, 100);
  CheckUi((BrandProgressFill.Left = 0) and
    (BrandProgressFill.Width = (BrandProgressTrack.ClientWidth * 250) div 1000),
    'Mode switch leaves stale activity geometry');
  SetBrandProgress(-1, 100);
  CheckUi(not BrandProgressDeterminate, 'Negative progress must use activity mode');
  SetBrandProgress(1, 0);
  CheckUi(not BrandProgressDeterminate, 'Zero total must use activity mode');
  ResetBrandProgress;
  SetBrandProgress(1, 100);
  CurInstallProgressChanged(500, 100);
  CheckUi(BrandProgressPosition = 1000, 'Progress exceeds the end of the track');
  ResetBrandProgress;
  SetBrandProgress(40, 100);
  CyclesBefore := CompletedProgressCycles;
  ResetBrandProgress;
  CheckUi(CompletedProgressCycles = CyclesBefore + 1,
    'Short measured phase reset without displaying its endpoint');
  CyclesBefore := CompletedProgressCycles;
  ResetBrandProgress;
  CheckUi(CompletedProgressCycles = CyclesBefore + 1,
    'Short activity phase reset without displaying its endpoint');
  SetBrandProgress(40, 100);
  WidthBefore := BrandProgressFill.Width;
  PositionBefore := BrandProgressPosition;
  ManagerOutput('NGT_PROGRESS|wrong-attempt|candidate_file_copy|0|0|0|10|100|10|100', False, False);
  CheckUi((BrandProgressPosition = PositionBefore) and (BrandProgressFill.Width = WidthBefore),
    'Foreign progress changes the current attempt');
  StopBrandProgress(False);
  CurInstallProgressChanged(100, 100);
  CheckUi((BrandProgressPosition = 400) and BrandProgressStopped,
    'Failure paints a successful completion');
  ResetBrandProgress;
  SetBrandProgressActive;
  StopBrandProgress(False);
  AnimateBrandProgress;
  CheckUi(not BrandProgressFill.Visible, 'Failure keeps an activity animation running');
  ResetBrandProgress;
  StopBrandProgress(True);
  CheckUi((BrandProgressPosition = 1000) and BrandProgressDeterminate,
    'Verified completion does not fill the track');
  ResetBrandProgress;
end;

procedure CheckRoundCard(Panel: TPanel);
var
  Rgn: THandle;
begin
  Rgn := CreateRoundRectRgn(0, 0, 1, 1, 0, 0);
  try
    CheckUi(GetWindowRgn(Panel.Handle, Rgn) <> 0, 'Missing card region');
    CheckUi(not PointInRegion(Rgn, 0, 0), 'Left top corner is square');
    CheckUi(not PointInRegion(Rgn, Panel.Width - 1, 0), 'Right top corner is square');
    CheckUi(not PointInRegion(Rgn, Panel.Width - 1, Panel.Height - 1), 'Right bottom corner is square');
    CheckUi(PointInRegion(Rgn, Panel.Width - 2, Panel.Height div 2), 'Right side clipped by stale region');
  finally
    DeleteObject(Rgn);
  end;
end;

procedure CheckButtonPixels;
var
  Screen, DC, Bitmap, OldBitmap: THandle;
  Bounds: TRect;
  X, Y, Borders, VisibleInk, HiddenInk: Integer;
  SavedCaption: String;
  NormalColor, HoverColor, PressedColor: Cardinal;
begin
  Screen := UiGetDC(0); DC := UiCreateDC(Screen); Bitmap := UiCreateBitmap(Screen, ScaleX(100), ScaleY(30)); OldBitmap := SelectObject(DC, Bitmap);
  try
    Bounds.Left := 0; Bounds.Top := 0; Bounds.Right := ScaleX(100); Bounds.Bottom := ScaleY(30);
    DrawBrandButton(WizardForm.CancelButton, DC, Bounds, False, 0, clWhite);
    CheckUi(UiGetPixel(DC, 0, 0) = clWhite, 'Button leaves a rectangle outside its rounded edge');
    Borders := 0;
    for Y := 0 to ScaleY(6) do if UiGetPixel(DC, Bounds.Right div 2, Y) = $0060A5C2 then Borders := Borders + 1;
    CheckUi(Borders = 1, 'Cancel button has multiple or scaled border rows');
    DrawBrandButton(WizardForm.NextButton, DC, Bounds, True, 0, clWhite);
    CheckUi(UiGetPixel(DC, 0, 0) = clWhite, 'Primary button outside background');
    for Y := 0 to ScaleY(6) do CheckUi(UiGetPixel(DC, Bounds.Right div 2, Y) <> $0060A5C2, 'Primary button has an unwanted border');
    CheckUi(UiGetPixel(DC, Bounds.Right div 2, ScaleY(4)) = $002DC6F4, 'Primary fill changed');
    NormalColor := UiGetPixel(DC, Bounds.Right div 2, ScaleY(4));
    DrawBrandButton(WizardForm.NextButton, DC, Bounds, True, $0040, clWhite);
    HoverColor := UiGetPixel(DC, Bounds.Right div 2, ScaleY(4));
    DrawBrandButton(WizardForm.NextButton, DC, Bounds, True, $0001, clWhite);
    PressedColor := UiGetPixel(DC, Bounds.Right div 2, ScaleY(4));
    CheckUi((NormalColor <> HoverColor) and (HoverColor <> PressedColor), 'Primary hover/pressed colors missing');
    DrawBrandButton(WizardForm.CancelButton, DC, Bounds, False, 0, clWhite);
    NormalColor := UiGetPixel(DC, Bounds.Right div 2, ScaleY(4));
    DrawBrandButton(WizardForm.CancelButton, DC, Bounds, False, $0040, clWhite);
    HoverColor := UiGetPixel(DC, Bounds.Right div 2, ScaleY(4));
    CheckUi(NormalColor <> HoverColor, 'Cancel hover color missing');
    SavedCaption := WizardForm.NextButton.Caption;
    WizardForm.NextButton.Caption := '&Install';
    SendMessage(WizardForm.NextButton.Handle, $0128, $00020002, 0);
    DrawBrandButton(WizardForm.NextButton, DC, Bounds, True, 0, clWhite);
    VisibleInk := 0;
    for X := 1 to Bounds.Right - 2 do
      for Y := 1 to Bounds.Bottom - 2 do
        if UiGetPixel(DC, X, Y) = $001F2729 then VisibleInk := VisibleInk + 1;
    DrawBrandButton(WizardForm.NextButton, DC, Bounds, True, $0100, clWhite);
    HiddenInk := 0;
    for X := 1 to Bounds.Right - 2 do
      for Y := 1 to Bounds.Bottom - 2 do
        if UiGetPixel(DC, X, Y) = $001F2729 then HiddenInk := HiddenInk + 1;
    WizardForm.NextButton.Caption := SavedCaption;
    CheckUi(VisibleInk > HiddenInk, 'Keyboard cue underline is not hidden by ODS_NOACCEL');
  finally
    SelectObject(DC, OldBitmap); DeleteObject(Bitmap); UiDeleteDC(DC); UiReleaseDC(0, Screen);
  end;
end;

procedure CheckCompactLayouts;
var
  Resolution, Zoom, W, H, Dpi, SavedWidth, SavedHeight, SavedPosition: Integer;
  SavedTick: Int64;
begin
  SavedPosition := BrandProgressPosition;
  SavedTick := BrandProgressAnimationTick;
  for Resolution := 0 to 3 do
    for Zoom := 0 to 3 do
    begin
      W := 1024; H := 768;
      if Resolution = 1 then begin W := 1280; H := 720; end;
      if Resolution = 2 then begin W := 1366; H := 768; end;
      if Resolution = 3 then begin W := 1920; H := 1080; end;
      Dpi := 96;
      if Zoom = 1 then Dpi := 120;
      if Zoom = 2 then Dpi := 144;
      if Zoom = 3 then Dpi := 192;
      W := W * 7 div 10 * 96 div Dpi;
      H := (H - 40 * Dpi div 96) * 6 div 10 * 96 div Dpi;
      if W > 640 then W := 640;
      if H > 300 then H := 300;
      WizardForm.Width := ScaleX(W); WizardForm.Height := ScaleY(H);
      LayoutDesktopWizard(WizardForm);
      CheckUi(BrandProgressPosition = SavedPosition, 'Layout resets measured progress');
      CheckUi(BrandProgressAnimationTick = SavedTick, 'Layout restarts activity timing');
      CheckUi(BrandProgressFill.Width = (BrandProgressTrack.ClientWidth * SavedPosition) div 1000,
        'Layout leaves the fill at the previous track width');
      CheckRoundCard(FinishInfo);
      CheckUi(WizardForm.CancelButton.Top >= 0, 'Cancel above window');
      CheckUi(WizardForm.CancelButton.Top + WizardForm.CancelButton.Height <= WizardForm.ClientHeight, 'Cancel below window');
      CheckUi(BrandProgressTrack.Left >= 0, 'Progress outside left edge');
      CheckUi(BrandProgressTrack.Top > WizardForm.StatusLabel.Top + WizardForm.StatusLabel.Height, 'Stage overlaps progress');
      CheckUi(BrandProgressTrack.Left + BrandProgressTrack.Width <= InstallCard.Width, 'Progress outside right edge');
      CheckUi(FinishInfo.Top + FinishInfo.Height <= FinishCard.Height, 'Open option below page');
      if CompactDesktopLayout then
      begin
        CheckUi(CompactSummary.Visible, 'Compact detail scroll pane missing');
        CheckUi(CompactSummary.Height >= ScaleY(16), 'Compact detail text has no readable row');
        CheckUi(FinishDetails.Height >= ScaleY(13), 'Finish explanation has no readable row');
      end;
    end;
  SavedWidth := InstallCard.Width; SavedHeight := InstallCard.Height;
  UiShowWindow(WizardForm.Handle, 6);
  LayoutDesktopWizard(WizardForm);
  UiShowWindow(WizardForm.Handle, 9);
  UiShowWindow(WizardForm.Handle, 0);
  LayoutDesktopWizard(WizardForm);
  CheckUi((InstallCard.Width = SavedWidth) and (InstallCard.Height = SavedHeight), 'Minimize/restore changed page bounds');
  CheckRoundCard(FinishInfo);
end;

function TestUserUILanguage: Integer;
  external 'GetUserDefaultUILanguage@kernel32.dll stdcall';

procedure CheckUninstallTheme;
var Form: TSetupForm; Button: TNewButton; SavedTrack, SavedFill: TPanel;
begin
  SavedTrack := BrandProgressTrack; SavedFill := BrandProgressFill;
  Form := CreateCustomForm(680, 350, False, False);
  try
    Button := TNewButton.Create(Form); Button.Parent := Form;
    CreateUninstallTheme(Form, Button, True);
    CheckUi(UninstallStage.Left > 0, 'Uninstall stage has no content inset');
    CheckUi(UninstallStage.Left + UninstallStage.Width <= Form.ClientWidth, 'Uninstall heading exceeds the working area');
    CheckUi(Button.Top + Button.Height <= Form.ClientHeight, 'Uninstall button is below the working area');
    CheckUi(BrandProgressTrack.Top + BrandProgressTrack.Height <= Button.Top, 'Uninstall progress overlaps the action area');
    CheckUi(BrandProgressTrack.Width > 0, 'Uninstall progress has no measurable track');
  finally
    Form.Free; BrandProgressTrack := SavedTrack; BrandProgressFill := SavedFill;
  end;
  CheckUi(UninstallOriginalProc = 0, 'Uninstall callback remains attached after the progress form is destroyed');
end;

procedure RunDesktopUiSelfTests;
var
  Tick: Int64;
  Phases: TArrayOfString;
  I, Loads, Layouts, Pass: Integer;
  Output, ExpectedLanguage, PidFixture: String;
  LanguageId: Integer;
begin
  Output := ExpandConstant('{param:UiTestResult|}');
  try
    CheckUi(SafeOperationId(NewUninstallOperationId), 'Native uninstall operation identity is invalid');
    PidFixture := ExpandConstant('{tmp}\pid-publication-fixture.pid');
    SaveStringToFile(PidFixture, '', False);
    CheckUi(ReadSetupProcessId(PidFixture) = 0, 'An empty PID file was treated as ready');
    SaveStringToFile(PidFixture, '123', False);
    CheckUi(ReadSetupProcessId(PidFixture) = 123, 'A legacy PID record was not accepted');
    SaveStringToFile(PidFixture, '123' + #10, False);
    CheckUi(ReadSetupProcessId(PidFixture) = 123, 'A complete PID record was not accepted');
    CheckUi((BrandProgressFill.Width = 0) or
      (BrandProgressFill.Left + BrandProgressFill.Width <= 0),
      'Initial progress exposes an unmeasured fill before the first extraction callback');
    ActiveBrandPage := wpInstalling;
    CheckExtractionMetrics;
    CheckTemporaryPackageExtraction;
    for Pass := 1 to 3 do CheckProgressTransitions;
    ExpectedLanguage := ExpandConstant('{param:UiExpectedLanguage|}');
    if ExpectedLanguage = '' then
    begin
      LanguageId := TestUserUILanguage;
      ExpectedLanguage := 'english';
      if (LanguageId and $03FF) = $0010 then ExpectedLanguage := 'italian';
      if (LanguageId = $0804) or (LanguageId = $1004) then ExpectedLanguage := 'chinesesimplified';
    end;
    CheckUi(ActiveLanguage = ExpectedLanguage, 'Unexpected installation language');
    CheckUi(InstallRail.Parent = WizardForm, 'Brand rail must extend through the footer');
    CheckUi(InstallRail.Height = WizardForm.ClientHeight, 'Brand rail height');
    if not CompactDesktopLayout then CheckUi(WizardForm.Bevel.Left = ScaleX(144), 'Footer separator crosses the rail');
    CheckUi(WizardForm.RunList.Parent = FinishInfo, 'Open option parent');
    CheckUi(WizardForm.RunList.Color = FinishInfo.Color, 'Open option background');
    SendMessage(WizardForm.NextButton.Handle, $00F4, 1, 1);
    CheckUi((GetWindowLong(WizardForm.NextButton.Handle, -16) and $000F) = $000B, 'Default-button change restored the native gray button');
    SendMessage(WizardForm.CancelButton.Handle, $0200, 0, 0);
    CheckUi(HoveredBrandButton = WizardForm.CancelButton.Handle, 'Mouse move does not set hover');
    SendMessage(WizardForm.CancelButton.Handle, $02A3, 0, 0);
    CheckUi(HoveredBrandButton = 0, 'Mouse leave does not clear hover');
    SetArrayLength(Phases, 8);
    Phases[0] := 'package_extraction';
    Phases[1] := 'package_source_verification';
    Phases[2] := 'candidate_file_copy';
    Phases[3] := 'candidate_verification';
    Phases[4] := 'database_migration';
    Phases[5] := 'application_health';
    Phases[6] := 'recovery';
    Phases[7] := 'rollback';
    for I := 0 to GetArrayLength(Phases) - 1 do
    begin
      ManagerOutput('NGT_PROGRESS|' + AttemptId + '|' + Phases[I] + '|1|1|0|1|10||', False, False);
      CheckUi(not BrandProgressDeterminate, 'Missing totals must use activity mode');
      BrandProgressAnimationTick := GetTickCount64 - 2000;
      Tick := BrandProgressAnimationTick;
      Loads := StageIconLoads; Layouts := DesktopLayoutCount;
      ManagerOutput('NGT_PROGRESS|' + AttemptId + '|' + Phases[I] + '|2|2|0|2|20||', False, False);
      CheckUi(StageIconLoads = Loads, 'Heartbeat reloads the stage bitmap');
      CheckUi(DesktopLayoutCount = Layouts, 'Heartbeat relayouts and erases the page');
      CheckUi(Tick = BrandProgressAnimationTick, 'Heartbeat restarted activity animation');
      AnimateBrandProgress;
      CheckUi(BrandProgressFill.Width > 0, 'Activity segment missing');
      ManagerOutput('NGT_PROGRESS|' + AttemptId + '|' + Phases[I] + '|3|3|0|4|40|10|100', False, False);
      CheckUi(BrandProgressDeterminate and (BrandProgressPosition = 400), 'Determinate byte progress: ' + IntToStr(BrandProgressPosition));
      ManagerOutput('NGT_PROGRESS|' + AttemptId + '|' + Phases[I] + '|4|4|0|3|30|10|100', False, False);
      CheckUi(BrandProgressPosition = 400, 'Progress moved backwards within a phase');
      ManagerOutput('NGT_PROGRESS|' + AttemptId + '|' + Phases[I] + '|5|5|1|10|100|10|100', False, False);
      CheckUi(BrandProgressPosition = 1000, 'Stage completion did not reach the end');
      CheckUi(InstallWarningActive, 'Cancel safety notice missing');
      ManagerOutput('NGT_PROGRESS|' + AttemptId + '|test_transition|0|5|0|0|0|10|100', False, False);
      CheckUi(BrandProgressPosition = 0, 'New phase did not reset its own progress');
    end;
    CheckButtonPixels;
    ManagerOutput('NGT_PROGRESS|' + AttemptId + '|package_source_verification|40|40|0|10|100|20|200', False, False);
    Loads := StageIconLoads;
    ManagerOutput('NGT_PROGRESS|' + AttemptId + '|package_source_verification|41|41|0|11|110|20|200', False, False);
    CheckUi(StageIconLoads = Loads, 'Slow-stage clock reloads every heartbeat');
    InstallMetrics.Visible := False;
    ManagerOutput('NGT_PROGRESS|' + AttemptId + '|package_source_verification|42|42|0|12|120|20|200', False, False);
    CheckUi(not InstallMetrics.Visible, 'Progress redraw revealed hidden metrics');
    InstallMetrics.Visible := True;
    CheckCompactLayouts;
    CheckUninstallTheme;
    SaveStringToFile(Output, 'PASS: empty initial fill and native pixels; three progress sequences; mode handoff, invalid counters, foreign task and failure stop; stable heartbeat; language, 16 normalized DPI layouts and minimize/restore; native uninstall identity and theme bounds', False);
    FinishUiTest(0);
  except
    SaveStringToFile(Output, 'FAIL: ' + GetExceptionMessage, False);
    FinishUiTest(1);
  end;
end;
