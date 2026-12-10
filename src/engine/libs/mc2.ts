// FirstScan's own version of the PLCopen motion blocks in Beckhoff's Tc2_MC2 library, with a
// simulated axis behind them. The blocks have the names, inputs and outputs that Beckhoff
// documents, so motion code written for TwinCAT compiles and moves an axis here without a
// drive, a motor or the NC. No Beckhoff code is used.
//
// The axis is ideal: it follows its set position exactly, with a trapezoidal velocity
// profile (constant acceleration and deceleration; Jerk is accepted and ignored). What the
// NC configuration holds in TwinCAT is here in Axis.Simulation, which exists only in
// FirstScan. The axes move once per scan, before the programs run (see __FS_PRESCAN_MC).

const AXIS = 'VAR_IN_OUT\n    Axis : AXIS_REF;\nEND_VAR'

/** A block that starts something on a rising edge of Execute and then watches it. */
function executeBlock(o: { name: string; inputs: string; start: string; done?: string; active?: boolean; watch?: string; vars?: string }): string {
  const done = o.done ?? 'Done'
  const active = o.active !== false
  return `
FUNCTION_BLOCK ${o.name}
${AXIS}
VAR_INPUT
    Execute : BOOL;             // a rising edge starts it
${o.inputs}
END_VAR
VAR_OUTPUT
    ${done} : BOOL;
    Busy : BOOL;${active ? '\n    Active : BOOL;' : ''}
    CommandAborted : BOOL;      // another command took over
    Error : BOOL;
    ErrorID : UDINT;
END_VAR
VAR
    {attribute 'hide'} _last : BOOL;
    {attribute 'hide'} _fresh : BOOL;
    {attribute 'hide'} _id : UDINT;
${o.vars ?? ''}
END_VAR
_fresh := FALSE;
IF Execute AND NOT _last THEN
    ${done} := FALSE; CommandAborted := FALSE; Error := FALSE; ErrorID := 0;
    ${o.start}
    IF _id = 0 THEN
        Busy := FALSE; Error := TRUE; ErrorID := Axis.__refused; _fresh := TRUE;
    ELSE
        Busy := TRUE;
    END_IF
END_IF
IF Busy THEN
    IF Axis.__err <> 0 THEN
        Busy := FALSE; ${done} := FALSE; Error := TRUE; ErrorID := Axis.__err; _fresh := TRUE;
    ELSIF Axis.__cmd <> _id THEN
        Busy := FALSE; ${done} := FALSE; CommandAborted := TRUE; _fresh := TRUE;
    ${o.watch ?? `ELSIF Axis.__mode = 0 THEN
        Busy := FALSE; ${done} := TRUE; _fresh := TRUE;`}
    END_IF
END_IF${active ? '\nActive := Busy;' : ''}
// the results stay while Execute is TRUE, and for one call when it already was FALSE
IF NOT Execute AND NOT Busy AND NOT _fresh THEN
    ${done} := FALSE; CommandAborted := FALSE; Error := FALSE; ErrorID := 0;
END_IF
_last := Execute;
END_FUNCTION_BLOCK
`
}

const MOVE_INPUTS = (first: string) => `    ${first} : LREAL;
    Velocity : LREAL;           // must be above 0
    Acceleration : LREAL;       // 0 means: the axis's own value
    Deceleration : LREAL;
    Jerk : LREAL;               // accepted, not used: the simulated profile is trapezoidal
    BufferMode : MC_BufferMode; // accepted, not used: a new command always takes over at once
    Options : ST_MoveOptions;`

/** A block that reads something while Enable is TRUE. */
function readBlock(name: string, outputs: string, body: string): string {
  return `
FUNCTION_BLOCK ${name}
${AXIS}
VAR_INPUT
    Enable : BOOL;
END_VAR
VAR_OUTPUT
    Valid : BOOL;
    Busy : BOOL;
    Error : BOOL;
${outputs}
END_VAR
Valid := Enable;
Busy := Enable;
Error := FALSE;
IF Enable THEN
${body}
END_IF
END_FUNCTION_BLOCK
`
}

const STATUS_BOOLS = ['ErrorStop', 'Disabled', 'Stopping', 'StandStill', 'DiscreteMotion', 'ContinuousMotion', 'SynchronizedMotion', 'Homing', 'ConstantVelocity', 'Accelerating', 'Decelerating']

export const MC2 = `
TYPE MC_Direction : (MC_Positive_Direction := 1, MC_Shortest_Way, MC_Negative_Direction, MC_Current_Direction, MC_Undefined_Direction := 128); END_TYPE
TYPE MC_AxisParameter : (CommandedPosition := 1, SWLimitPos, SWLimitNeg, EnableLimitPos, EnableLimitNeg, EnablePosLagMonitoring, MaxPositionLag, MaxVelocitySystem,
    MaxVelocityAppl, ActualVelocity, CommandedVelocity, MaxAccelerationSystem, MaxAccelerationAppl, MaxDecelerationSystem, MaxDecelerationAppl,
    MaxJerkSystem, MaxJerkAppl, AxisId := 1000, AxisVeloManSlow, AxisVeloManFast, AxisVeloMax, AxisAcc, AxisDec, AxisJerk, MaxJerk, AxisMaxVelocity,
    AxisRapidTraverseVelocity, AxisManualVelocityFast, AxisManualVelocitySlow, AxisCalibrationVelocityForward, AxisCalibrationVelocityBackward,
    AxisJogIncrementForward, AxisJogIncrementBackward, AxisEnMinSoftPosLimit, AxisMinSoftPosLimit, AxisEnMaxSoftPosLimit, AxisMaxSoftPosLimit,
    AxisEnPositionLagMonitoring, AxisMaxPosLagValue, AxisMaxPosLagFilterTime, AxisEnPositionRangeMonitoring, AxisPositionRangeWindow,
    AxisEnTargetPositionMonitoring, AxisTargetPositionWindow, AxisTargetPositionMonitoringTime, AxisEnInTargetTimeout, AxisInTargetTimeout,
    AxisEnMotionMonitoring, AxisMotionMonitoringWindow, AxisMotionMonitoringTime, AxisDelayTimeVeloPosition, AxisEnLoopingDistance, AxisLoopingDistance,
    AxisBacklash, AxisEnDataPersistence, AxisRefVeloOnRefOutput, AxisOverrideType, AxisEncoderScalingFactor, AxisEncoderOffset,
    AxisEncoderDirectionInverse, AxisEncoderMask, AxisEncoderModuloValue, AxisModuloToleranceWindow, AxisEnablePosCorrection, AxisPosCorrectionFilterTime,
    AxisUnitInterpretation, AxisMotorDirectionInverse, AxisCycleTime, AxisFastStopSignalType, AxisFastAcc, AxisFastDec, AxisFastJerk,
    AxisEncoderScalingNumerator, AxisEncoderScalingDenominator, AxisMaximumAcceleration, AxisMaximumDeceleration, AxisVeloJumpFactor,
    AxisToleranceBallAuxAxis, AxisMaxPositionDeviationAuxAxis, AxisErrorPropagationMode, AxisErrorPropagationDelay, AxisCoupleSlaveToActualValues,
    AxisAllowMotionCmdToSlaveAxis, AxisAllowMotionCmdToExtSetAxis, AxisEncoderSubMask, AxisEncoderReferenceSystem, AxisEncoderPositionFilterPT1,
    AxisEncoderVelocityFilterPT1, AxisEncoderAccelerationFilterPT1, AxisEncoderMode, AxisEncoderHomingInvDirCamSearch, AxisEncoderHomingInvDirSyncSearch,
    AxisEncoderHomingCalibValue, AxisEncoderReferenceMode, AxisRefVeloOutputRatio, AxisDrivePositionOutputScaling, AxisDriveVelocityOutputScaling,
    AxisDriveVelocityOutputDelay, AxisDriveMinOutputLimitation, AxisDriveMaxOutputLimitation, AxisTorqueInputScaling, AxisTorqueInputFilterPT1,
    AxisTorqueDerivationInputFilterPT1, AxisTorqueOutputScaling, AxisTorqueOutputDelay, AxisAccelerationOutputScaling, AxisAccelerationOutputDelay,
    AxisDrivePosOutputSmoothFilterType, AxisDrivePosOutputSmoothFilterTime, AxisDrivePosOutputSmoothFilterOrder, AxisDriveMode,
    AxisDriftCompensationOffset, AxisPositionControlKv, AxisCtrlVelocityPreCtrlWeight, AxisControllerMode, AxisCtrlAutoOffset, AxisCtrlAutoOffsetTimer,
    AxisCtrlAutoOffsetLimit, AxisSlaveCouplingControlKcp, AxisCtrlOutputLimit, AxisTargetPosition := 2000, AxisRemainingTimeToGo,
    AxisRemainingDistanceToGo, AxisMcSetPositionOffset, AxisGearRatio := 3000, NcSafCycleTime := 4000, NcSvbCycleTime) DINT;
END_TYPE
TYPE E_ReadMode : (READMODE_ONCE := 1, READMODE_CYCLIC); END_TYPE
TYPE E_NcDriveType : (NcDriveType_undefined := 0, NcDriveType_M2400_DAC1 := 1, NcDriveType_M2400_DAC2 := 2, NcDriveType_M2400_DAC3 := 3, NcDriveType_M2400_DAC4 := 4,
    NcDriveType_KL4xxx := 5, NcDriveType_KL4xxx_NonLinear := 6, NcDriveType_Discete_TwoSpeed := 7, NcDriveType_Stepper := 8, NcDriveType_Sercos := 9, NcDriveType_KL5051 := 10,
    NcDriveType_AX2000_B200 := 11, NcDriveType_ProfilDrive := 12, NcDriveType_Universal := 13, NcDriveType_NcBackplane := 14, NcDriveType_CANopen_Lenze := 15,
    NcDriveType_CANopen_DS402_MDP742 := 16, NcDriveType_AX2000_B900 := 17, NcDriveType_KL2531_Stepper := 20, NcDriveType_KL2532_DC := 21, NcDriveType_TCOM := 22,
    NcDriveType_MDP_733 := 23, NcDriveType_MDP_703 := 24) DWORD;
END_TYPE
TYPE E_NcEncoderType : (NcEncoderType_undefined, NcEncoderType_Simulation, NcEncoderType_ABS_M3000, NcEncoderType_INC_M31X0, NcEncoderType_INC_KL5101, NcEncoderType_ABS_KL5001_SSI,
    NcEncoderType_INC_KL5051, NcEncoderType_ABS_KL30XX, NcEncoderType_INC_Sercos_P, NcEncoderType_INC_Sercos_PV, NcEncoderType_INC_Binary, NcEncoderType_ABS_M2510,
    NcEncoderType_ABS_FOX50, NcEncoderType_HYDRAULIC_FORCE, NcEncoderType_AX2000_B200, NcEncoderType_PROFIDRIVE, NcEncoderType_UNIVERSAL, NcEncoderType_NCBACKPLANE,
    NcEncoderType_CANOPEN_LENZE, NcEncoderType_CANOPEN_DS402_MDP513_MDP742, NcEncoderType_AX2000_B900, NcEncoderType_KL5151, NcEncoderType_IP5209, NcEncoderType_KL2531_Stepper,
    NcEncoderType_KL2532_DC, NcEncoderType_TIMEBASEGENERATOR, NcEncoderType_INC_TCOM, NcEncoderType_CANOPEN_MDP513_64BIT, NcEncoderType_SPECIFIC) DWORD;
END_TYPE
TYPE E_NcAxisType : (NcAxisType_undefined := 0, NcAxisType_Continious := 1, NcAxisType_Discrete_TwoSpeed := 2, NcAxisType_LowCostStepper_DigIO := 3, NcAxisType_Encoder := 5,
    NcAxisType_Hydraulic := 6, NcAxisType_TimeGenerator := 7, NcAxisType_Specific := 100) DWORD;
END_TYPE
TYPE ST_TorqueControlOptions :
STRUCT
    EnableManualTorqueStartValue : BOOL;
    ManualTorqueStartValue : LREAL;
END_STRUCT
END_TYPE
TYPE ST_DriveAddress :
STRUCT
    NetID : T_AmsNetId;
    NetIdBytes : ARRAY[0..5] OF BYTE;
    SlaveAddress : T_AmsPort;
    Channel : BYTE;
    NcDriveId : DWORD;
    NcDriveIndex : DWORD;
    NcDriveType : E_NcDriveType;
    NcEncoderId : DWORD;
    NcEncoderIndex : DWORD;
    NcEncoderType : E_NcEncoderType;
    NcAxisId : DWORD;
    NcAxisType : E_NcAxisType;
    TcDriveObjectId : DWORD;
    TcEncoderObjectId : DWORD;
    TcAxisObjectId : DWORD;
END_STRUCT
END_TYPE
TYPE MC_BufferMode : (MC_Aborting, MC_Buffered, MC_BlendingLow, MC_BlendingPrevious, MC_BlendingNext, MC_BlendingHigh); END_TYPE
TYPE MC_HomingMode : (MC_DefaultHoming, MC_Direct, MC_ForceCalibration, MC_ResetCalibration); END_TYPE
TYPE E_JogMode : (MC_JOGMODE_STANDARD_SLOW, MC_JOGMODE_STANDARD_FAST, MC_JOGMODE_CONTINOUS, MC_JOGMODE_INCHING, MC_JOGMODE_INCHING_MODULO); END_TYPE
TYPE MC_AxisStates : (MC_AXISSTATE_UNDEFINED, MC_AXISSTATE_DISABLED, MC_AXISSTATE_STANDSTILL, MC_AXISSTATE_ERRORSTOP, MC_AXISSTATE_STOPPING,
    MC_AXISSTATE_HOMING, MC_AXISSTATE_DISCRETEMOTION, MC_AXISSTATE_CONTINOUSMOTION, MC_AXISSTATE_SYNCHRONIZEDMOTION); END_TYPE
TYPE E_EncoderReferenceMode : (ENCODERREFERENCEMODE_DEFAULT := 0, ENCODERREFERENCEMODE_PLCCAM := 1, ENCODERREFERENCEMODE_HARDWARESYNC := 2,
    ENCODERREFERENCEMODE_HARDWARELATCHPOS := 3, ENCODERREFERENCEMODE_HARDWARELATCHNEG := 4, ENCODERREFERENCEMODE_SOFTWARESYNC := 5,
    ENCODERREFERENCEMODE_SOFTDRIVELATCHPOS := 6, ENCODERREFERENCEMODE_SOFTDRIVELATCHNEG := 7) UDINT; END_TYPE

VAR_GLOBAL CONSTANT
    DEFAULT_HOME_POSITION : LREAL := 3.0E38;    // "use the axis's own reference position"
END_VAR

TYPE ST_MoveOptions :
STRUCT
    EnableBlendingPosition : BOOL;
    BlendingPosition : LREAL;
    IgnorePositionMonitoring : BOOL;
    EnableStopPositionMonitoring : BOOL;
END_STRUCT
END_TYPE

TYPE ST_HomingOptions :
STRUCT
    ClearPositionLag : BOOL;
    SearchDirection : MC_Direction := MC_Undefined_Direction;
    SearchVelocity : LREAL;
    SyncDirection : MC_Direction := MC_Undefined_Direction;
    SyncVelocity : LREAL;
    ReferenceMode : E_EncoderReferenceMode := ENCODERREFERENCEMODE_DEFAULT;
END_STRUCT
END_TYPE

TYPE ST_SetPositionOptions :
STRUCT
    ClearPositionLag : BOOL;
    SelectEncoderIndex : BOOL;
    EncoderIndex : UINT;
    ClearPositionOffset : BOOL;
END_STRUCT
END_TYPE

TYPE ST_PowerOptions :
STRUCT
    {attribute 'hide'} _reserved : BYTE;
END_STRUCT
END_TYPE

TYPE ST_AdsAddress :
STRUCT
    NetId : STRING(23);
    Port : UINT;
    Channel : UINT;
END_STRUCT
END_TYPE

TYPE ST_AxisOpModes :
STRUCT
    PositionAreaMonitoring : BOOL;
    TargetPositionMonitoring : BOOL;
    LoopMode : BOOL;
    MotionMonitoring : BOOL;
    PEHTimeMonitoring : BOOL;
    BacklashCompensation : BOOL;
    DelayedErrorReaction : BOOL;
    Modulo : BOOL;
    SimulationAxis : BOOL;
    PositionLagMonitoring : BOOL;
    VelocityLagMonitoring : BOOL;
    SoftLimitMinMonitoring : BOOL;
    SoftLimitMaxMonitoring : BOOL;
    PositionCorrection : BOOL;
    AllowSlaveCommands : BOOL;
    AllowExtSetAxisCommands : BOOL;
END_STRUCT
END_TYPE

TYPE ST_AxisStatus :
STRUCT
    UpdateTaskIndex : BYTE;
    UpdateCycleTime : LREAL;
    CycleCounter : UDINT;
    NcCycleCounter : UDINT;
    MotionState : MC_AxisStates;
    Error : BOOL;
    ErrorId : UDINT;
    // the PLCopen states: exactly one of these is TRUE
    ErrorStop : BOOL;
    Disabled : BOOL;
    Stopping : BOOL;
    StandStill : BOOL;
    DiscreteMotion : BOOL;
    ContinuousMotion : BOOL;
    SynchronizedMotion : BOOL;
    Homing : BOOL;
    ConstantVelocity : BOOL;
    Accelerating : BOOL;
    Decelerating : BOOL;
    Operational : BOOL;
    ControlLoopClosed : BOOL;
    HasJob : BOOL;
    HasBeenStopped : BOOL;
    NewTargetPosition : BOOL;
    InPositionArea : BOOL;
    InTargetPosition : BOOL;
    ProtectedMode : BOOL;
    Homed : BOOL;
    HomingBusy : BOOL;
    MotionCommandsLocked : BOOL;
    SoftLimitMinExceeded : BOOL;
    SoftLimitMaxExceeded : BOOL;
    Moving : BOOL;
    PositiveDirection : BOOL;
    NegativeDirection : BOOL;
    NotMoving : BOOL;
    Compensating : BOOL;
    ExtSetPointGenEnabled : BOOL;
    PhasingActive : BOOL;
    ExternalLatchValid : BOOL;
    CamDataQueued : BOOL;
    CamTableQueued : BOOL;
    CamScalingPending : BOOL;
    CmdBuffered : BOOL;
    PTPmode : BOOL;
    DriveDeviceError : BOOL;
    IoDataInvalid : BOOL;
    ErrorPropagationDelayed : BOOL;
    DriveLimitActive : BOOL;
    Coupled : BOOL;
    OpMode : ST_AxisOpModes;
    NcApplicationRequest : BOOL;
END_STRUCT
END_TYPE

TYPE NCTOPLC_AXIS_REF :
STRUCT
    StateDWord : DWORD;
    ErrorCode : DWORD;
    AxisState : DWORD;              // 0 inactive, 1 running, 2 override zero, 3 constant velocity, 4 accelerating, 5 decelerating
    AxisModeConfirmation : DWORD;
    HomingState : DWORD;
    CoupleState : DWORD;
    SvbEntries : DWORD;
    SafEntries : DWORD;
    AxisId : DWORD;
    OpModeDWord : DWORD;
    ActPos : LREAL;
    ModuloActPos : LREAL;
    ActiveControlLoopIndex : WORD;
    ControlLoopIndex : WORD;
    ModuloActTurns : DINT;
    ActVelo : LREAL;
    PosDiff : LREAL;
    SetPos : LREAL;
    SetVelo : LREAL;
    SetAcc : LREAL;
    TargetPos : LREAL;
    ModuloSetPos : LREAL;
    ModuloSetTurns : DINT;
    CmdNo : WORD;
    CmdState : WORD;
    SetJerk : LREAL;
    SetTorque : LREAL;
    ActTorque : LREAL;
    StateDWord2 : DWORD;
    StateDWord3 : DWORD;
    TouchProbeState : DWORD;
    TouchProbeCounter : DWORD;
    CamCouplingTableID : ARRAY[0..7] OF UINT;
    ActTorqueDerivative : LREAL;
    SetTorqueDerivative : LREAL;
    AbsPhasingPos : LREAL;
    TorqueOffset : LREAL;
    ActPosWithoutPosCorrection : LREAL;
    ActAcc : LREAL;
    DcTimeStamp : UDINT;
    UserData : LREAL;
END_STRUCT
END_TYPE

TYPE PLCTONC_AXIS_REF :
STRUCT
    ControlDWord : DWORD;
    Override : UDINT;
    AxisModeRequest : UDINT;
    AxisModeDWord : UDINT;
    AxisModeLReal : LREAL;
    PositionCorrection : LREAL;
    ExtSetPos : LREAL;
    ExtSetVelo : LREAL;
    ExtSetAcc : LREAL;
    ExtSetDirection : DINT;
    ExtControllerOutput : LREAL;
    GearRatio1 : LREAL;
    GearRatio2 : LREAL;
    GearRatio3 : LREAL;
    GearRatio4 : LREAL;
    MapState : BOOL;
    PlcCycleControl : BYTE;
    PlcCycleCount : BYTE;
    ExtTorque : LREAL;
END_STRUCT
END_TYPE

// What the NC configuration holds in TwinCAT. This member exists only in FirstScan.
TYPE ST_FirstScanAxis :
STRUCT
    MaxVelocity : LREAL := 2000.0;      // a faster command is refused
    Acceleration : LREAL := 1500.0;     // used when a block's Acceleration is 0
    Deceleration : LREAL := 1500.0;     // used when a block's Deceleration is 0
    JogVelocitySlow : LREAL := 100.0;
    JogVelocityFast : LREAL := 600.0;
    HomePosition : LREAL := 0.0;        // where MC_Home puts the axis when given DEFAULT_HOME_POSITION
    HomingTime : LREAL := 0.5;          // how long the default homing takes, in seconds
    Fault : UDINT;                      // write an error number here to put the axis into an error; MC_Reset clears it
END_STRUCT
END_TYPE

VAR_GLOBAL
    {attribute 'hide'} __mcAxes : ARRAY[1..255] OF POINTER TO AXIS_REF;
    {attribute 'hide'} __mcAxisCount : INT;
END_VAR

FUNCTION_BLOCK AXIS_REF
VAR_INPUT
    PlcToNc : PLCTONC_AXIS_REF;
END_VAR
VAR_OUTPUT
    NcToPlc : NCTOPLC_AXIS_REF;     // refreshed every scan
    ADS : ST_AdsAddress;
    Status : ST_AxisStatus;         // refreshed by ReadStatus
    DriveAddress : ST_DriveAddress;
END_VAR
VAR
    Simulation : ST_FirstScanAxis;
    {attribute 'hide'} __power : BOOL;
    {attribute 'hide'} __enP : BOOL;
    {attribute 'hide'} __enN : BOOL;
    {attribute 'hide'} __override : LREAL := 100.0;
    {attribute 'hide'} __err : UDINT;
    {attribute 'hide'} __refused : UDINT;       // why the last command was not accepted
    {attribute 'hide'} __parId : ARRAY[0..23] OF DINT;      // parameters that were written with MC_WriteParameter
    {attribute 'hide'} __parValue : ARRAY[0..23] OF LREAL;
    {attribute 'hide'} __parCount : INT;
    {attribute 'hide'} __mode : INT;            // 0 idle, 1 to a position, 2 at a velocity, 3 halting, 4 stopping, 5 homing
    {attribute 'hide'} __cmd : UDINT;           // counts the commands; a block knows its own number
    {attribute 'hide'} __target : LREAL;        // a position in mode 1, a velocity in mode 2
    {attribute 'hide'} __vCmd : LREAL;
    {attribute 'hide'} __acc : LREAL;
    {attribute 'hide'} __dec : LREAL;
    {attribute 'hide'} __pos : LREAL;
    {attribute 'hide'} __vel : LREAL;
    {attribute 'hide'} __accNow : LREAL;
    {attribute 'hide'} __homed : BOOL;
    {attribute 'hide'} __hold : BOOL;           // MC_Stop keeps the axis while its Execute is TRUE
    {attribute 'hide'} __stopped : BOOL;
    {attribute 'hide'} __homeLeft : LREAL;
    {attribute 'hide'} __homePos : LREAL;
    {attribute 'hide'} __id : UDINT;
    {attribute 'hide'} __cycles : UDINT;
END_VAR
ReadStatus();

METHOD FB_init : BOOL
VAR_INPUT
    bInitRetains : BOOL;
    bInCopyCode : BOOL;
END_VAR
IF __mcAxisCount < 255 THEN
    __mcAxisCount := __mcAxisCount + 1;
    __mcAxes[__mcAxisCount] := THIS;
    __id := INT_TO_UDINT(__mcAxisCount);
END_IF
END_METHOD

// Begins a motion. Gives the number of the new command, or 0 when it is refused (see __refused).
METHOD __Start : UDINT
VAR_INPUT
    mode : INT;
    target : LREAL;
    v : LREAL;
    a : LREAL;
    d : LREAL;
END_VAR
VAR
    forward : BOOL;
END_VAR
__refused := 0;
IF __err <> 0 THEN
    __refused := 16#4B01;       // the axis cannot be started: it is in an error
ELSIF NOT __power THEN
    __refused := 16#4B09;       // the axis is not ready
ELSIF (__mode = 4 AND mode <> 4) OR (__mode = 5 AND mode <> 4) THEN
    __refused := 16#4B01;       // held by MC_Stop, or homing
ELSIF a < 0.0 OR d < 0.0 THEN
    __refused := 16#4B06;       // a parameter is not correct
ELSIF (mode = 1 OR mode = 2) AND (v <= 0.0 OR v > Simulation.MaxVelocity) THEN
    __refused := 16#4B06;
END_IF
IF __refused = 0 AND (mode = 1 OR mode = 2) THEN
    IF mode = 1 THEN forward := target >= __pos; ELSE forward := target >= 0.0; END_IF
    IF (forward AND NOT __enP AND (mode = 2 OR target <> __pos)) OR (NOT forward AND NOT __enN) THEN
        __refused := 16#4B09;   // that direction is not enabled
    END_IF
END_IF
IF __refused <> 0 THEN
    RETURN;
END_IF
__vCmd := v;
IF a > 0.0 THEN __acc := a; ELSE __acc := Simulation.Acceleration; END_IF
IF d > 0.0 THEN __dec := d; ELSE __dec := Simulation.Deceleration; END_IF
__target := target;
__mode := mode;
__hold := mode = 4;
__stopped := FALSE;
__cmd := __cmd + 1;
__Start := __cmd;
END_METHOD

// Says no to a command. Gives 0, the number of no command.
METHOD __Refuse : UDINT
VAR_INPUT
    why : UDINT;
END_VAR
__refused := why;
END_METHOD

METHOD __Home : UDINT
VAR_INPUT
    position : LREAL;
    homingMode : MC_HomingMode;
END_VAR
__refused := 0;
IF __err <> 0 THEN
    __refused := 16#4B01;
ELSIF __mode <> 0 THEN
    __refused := 16#4B0A;       // referencing could not be started: the axis is busy
ELSIF homingMode = MC_DefaultHoming AND NOT __power THEN
    __refused := 16#4B09;
END_IF
IF __refused <> 0 THEN
    RETURN;
END_IF
CASE homingMode OF
    MC_Direct:
        __SetPos(position, FALSE);
        __homed := TRUE;
    MC_ForceCalibration:
        __homed := TRUE;
    MC_ResetCalibration:
        __homed := FALSE;
ELSE
    __homed := FALSE;
    IF position = DEFAULT_HOME_POSITION THEN __homePos := Simulation.HomePosition; ELSE __homePos := position; END_IF
    __homeLeft := Simulation.HomingTime;
    __mode := 5;
END_CASE
__cmd := __cmd + 1;
__Home := __cmd;
END_METHOD

METHOD __SetPos : BOOL
VAR_INPUT
    position : LREAL;
    relative : BOOL;
END_VAR
VAR
    shift : LREAL;
END_VAR
IF relative THEN shift := position; ELSE shift := position - __pos; END_IF
__pos := __pos + shift;
IF __mode = 1 THEN __target := __target + shift; END_IF
__Publish();
END_METHOD

METHOD __SetPower : BOOL
VAR_INPUT
    enable : BOOL;
    positive : BOOL;
    negative : BOOL;
    override : LREAL;
END_VAR
__power := enable;
__enP := positive;
__enN := negative;
__override := LIMIT(0.0, override, 100.0);
END_METHOD

// An NC parameter of the axis. What the simulated axis has an answer for comes from the axis; what was
// written before comes back as written; anything else is 0.
METHOD __GetPar : LREAL
VAR_INPUT
    id : DINT;
END_VAR
VAR
    i : INT;
END_VAR
i := 0;
WHILE i < __parCount DO
    IF __parId[i] = id THEN __GetPar := __parValue[i]; RETURN; END_IF
    i := i + 1;
END_WHILE
CASE id OF
    1, 2000: __GetPar := SEL(__mode = 1, __pos, __target);                 // commanded and target position
    10, 11: __GetPar := __vel;
    8, 9, 1003, 1008: __GetPar := Simulation.MaxVelocity;
    12, 13, 1004: __GetPar := Simulation.Acceleration;
    14, 15, 1005: __GetPar := Simulation.Deceleration;
    1001, 1011: __GetPar := Simulation.JogVelocitySlow;
    1002, 1010: __GetPar := Simulation.JogVelocityFast;
    1000: __GetPar := 1.0;                                                 // the axis ID
    2002: __GetPar := SEL(__mode = 1, 0.0, __target - __pos);             // remaining distance
END_CASE
END_METHOD

METHOD __SetPar : BOOL
VAR_INPUT
    id : DINT;
    value : LREAL;
END_VAR
VAR
    i : INT;
END_VAR
// the settings the simulated axis has are changed themselves
CASE id OF
    8, 9, 1003, 1008: Simulation.MaxVelocity := value; __SetPar := TRUE; RETURN;
    12, 13, 1004: Simulation.Acceleration := value; __SetPar := TRUE; RETURN;
    14, 15, 1005: Simulation.Deceleration := value; __SetPar := TRUE; RETURN;
    1001, 1011: Simulation.JogVelocitySlow := value; __SetPar := TRUE; RETURN;
    1002, 1010: Simulation.JogVelocityFast := value; __SetPar := TRUE; RETURN;
END_CASE
i := 0;
WHILE i < __parCount DO
    IF __parId[i] = id THEN __parValue[i] := value; __SetPar := TRUE; RETURN; END_IF
    i := i + 1;
END_WHILE
IF __parCount > 23 THEN RETURN; END_IF
__parId[__parCount] := id;
__parValue[__parCount] := value;
__parCount := __parCount + 1;
__SetPar := TRUE;
END_METHOD

METHOD __Reset : BOOL
__err := 0;
Simulation.Fault := 0;
__Publish();
END_METHOD

// MC_Stop tells the axis whether it is still holding it.
METHOD __KeepStopped : BOOL
VAR_INPUT
    id : UDINT;
    hold : BOOL;
END_VAR
IF id = __cmd THEN __hold := hold; END_IF
END_METHOD

// One scan of motion.
METHOD __Step : BOOL
VAR_INPUT
    dt : LREAL;         // seconds
END_VAR
VAR
    old : LREAL;
    dist : LREAL;
    dir : LREAL;
    v : LREAL;
    vMax : LREAL;
    curve : LREAL;
    vTarget : LREAL;
    rate : LREAL;
END_VAR
old := __vel;
__cycles := __cycles + 1;
IF Simulation.Fault <> 0 AND __err = 0 THEN
    __err := Simulation.Fault;
END_IF
IF NOT __power OR __err <> 0 THEN
    // no torque, or an error: the axis stands still and whatever it was doing ends
    __vel := 0.0;
    IF __mode <> 0 THEN
        __mode := 0;
        __cmd := __cmd + 1;
    END_IF
ELSE
    CASE __mode OF
    1:  // to a position
        dist := __target - __pos;
        IF dist >= 0.0 THEN dir := 1.0; ELSE dir := -1.0; END_IF
        v := __vel * dir;                               // speed towards the target
        vMax := __vCmd * __override / 100.0;
        // the fastest speed from which it can still stop in time, braking in steps of one scan
        curve := SQRT(__dec * dt * __dec * dt / 4.0 + 2.0 * __dec * ABS(dist)) - __dec * dt / 2.0;
        IF v < 0.0 THEN
            v := MIN(0.0, v + __dec * dt);              // moving away from the target: brake first
        ELSE
            vTarget := MIN(vMax, curve);
            IF v < vTarget THEN
                v := MIN(vTarget, v + __acc * dt);
            ELSE
                v := MAX(vTarget, v - __dec * dt);
            END_IF
        END_IF
        IF dist = 0.0 AND v >= 0.0 AND v <= __dec * dt THEN
            __vel := 0.0;                               // there, and slow enough to stand still
            __mode := 0;
        ELSIF v > 0.0 AND v * dt >= ABS(dist) AND v <= curve + __dec * dt THEN
            __pos := __target;                          // arrives in this scan, stands still in the next
            __vel := dir * v;
        ELSE
            __pos := __pos + dir * v * dt;
            __vel := dir * v;
        END_IF
    2:  // at a velocity
        vTarget := __target * __override / 100.0;
        IF ABS(vTarget) > ABS(__vel) AND vTarget * __vel >= 0.0 THEN rate := __acc; ELSE rate := __dec; END_IF
        IF __vel < vTarget THEN
            __vel := MIN(vTarget, __vel + rate * dt);
        ELSE
            __vel := MAX(vTarget, __vel - rate * dt);
        END_IF
        __pos := __pos + __vel * dt;
    3, 4:  // coming to a stop
        IF __vel > 0.0 THEN
            __vel := MAX(0.0, __vel - __dec * dt);
        ELSE
            __vel := MIN(0.0, __vel + __dec * dt);
        END_IF
        __pos := __pos + __vel * dt;
        IF __vel = 0.0 THEN
            __stopped := TRUE;
            IF __mode = 3 OR NOT __hold THEN __mode := 0; END_IF
        END_IF
    5:  // homing
        __homeLeft := __homeLeft - dt;
        IF __homeLeft <= 0.0 THEN
            __pos := __homePos;
            __homed := TRUE;
            __mode := 0;
        END_IF
    END_CASE
END_IF
IF dt > 0.0 THEN __accNow := (__vel - old) / dt; ELSE __accNow := 0.0; END_IF
__Publish();
END_METHOD

// Puts the state of the axis where the NC would put it.
METHOD __Publish : BOOL
VAR
    s : DWORD;
END_VAR
NcToPlc.ActPos := __pos;
NcToPlc.SetPos := __pos;
NcToPlc.ActPosWithoutPosCorrection := __pos;
NcToPlc.ActVelo := __vel;
NcToPlc.SetVelo := __vel;
NcToPlc.ActAcc := __accNow;
NcToPlc.SetAcc := __accNow;
NcToPlc.PosDiff := 0.0;
IF __mode = 1 THEN NcToPlc.TargetPos := __target; ELSIF __mode = 0 THEN NcToPlc.TargetPos := __pos; END_IF
NcToPlc.ModuloActPos := MODABS(__pos, 360.0);
NcToPlc.ModuloSetPos := NcToPlc.ModuloActPos;
NcToPlc.ModuloActTurns := MODTURNS(__pos, 360.0);
NcToPlc.ModuloSetTurns := NcToPlc.ModuloActTurns;
NcToPlc.ErrorCode := __err;
NcToPlc.AxisId := __id;
NcToPlc.CmdNo := UDINT_TO_WORD(__cmd MOD 65536);
NcToPlc.OpModeDWord := 16#100;      // bit 8: a simulation axis
IF __mode = 0 OR NOT __power THEN
    NcToPlc.AxisState := 0;
ELSIF __override = 0.0 THEN
    NcToPlc.AxisState := 2;
ELSIF __accNow = 0.0 THEN
    NcToPlc.AxisState := 3;
ELSIF __accNow * __vel > 0.0 THEN
    NcToPlc.AxisState := 4;
ELSE
    NcToPlc.AxisState := 5;
END_IF
s := 0;
IF __power AND __err = 0 THEN s := s OR 16#1; END_IF                  // operational
IF __homed THEN s := s OR 16#2; END_IF
IF __vel = 0.0 THEN s := s OR 16#4; END_IF                            // not moving
IF __mode = 0 THEN s := s OR 16#18; END_IF                            // in position area, in target position
IF __stopped THEN s := s OR 16#80; END_IF                             // has been stopped
IF __mode <> 0 THEN s := s OR 16#100; END_IF                          // has a job
IF __vel > 0.0 THEN s := s OR 16#200; END_IF
IF __vel < 0.0 THEN s := s OR 16#400; END_IF
IF __mode = 5 THEN s := s OR 16#800; END_IF                           // homing busy
IF __vel <> 0.0 AND __accNow = 0.0 THEN s := s OR 16#1000; END_IF     // constant velocity
IF __mode = 2 THEN s := s OR 16#80000; END_IF                         // continuous motion
IF __power THEN s := s OR 16#100000; END_IF                           // control loop closed
IF __mode = 4 THEN s := s OR 16#20000000; END_IF                      // motion commands locked
NcToPlc.StateDWord := s;
END_METHOD

ACTION ReadStatus:
Status.UpdateTaskIndex := 1;
Status.UpdateCycleTime := UDINT_TO_LREAL(_TaskInfo[1].CycleTime) / 1.0E7;
Status.CycleCounter := _TaskInfo[1].CycleCount;
Status.NcCycleCounter := __cycles;
Status.Error := __err <> 0;
Status.ErrorId := __err;
Status.ErrorStop := __err <> 0;
Status.Disabled := __err = 0 AND NOT __power;
Status.Stopping := __err = 0 AND __power AND __mode = 4;
Status.Homing := __err = 0 AND __power AND __mode = 5;
Status.DiscreteMotion := __err = 0 AND __power AND (__mode = 1 OR __mode = 3);
Status.ContinuousMotion := __err = 0 AND __power AND __mode = 2;
Status.SynchronizedMotion := FALSE;
Status.StandStill := __err = 0 AND __power AND __mode = 0;
IF Status.ErrorStop THEN Status.MotionState := MC_AXISSTATE_ERRORSTOP;
ELSIF Status.Disabled THEN Status.MotionState := MC_AXISSTATE_DISABLED;
ELSIF Status.Stopping THEN Status.MotionState := MC_AXISSTATE_STOPPING;
ELSIF Status.Homing THEN Status.MotionState := MC_AXISSTATE_HOMING;
ELSIF Status.DiscreteMotion THEN Status.MotionState := MC_AXISSTATE_DISCRETEMOTION;
ELSIF Status.ContinuousMotion THEN Status.MotionState := MC_AXISSTATE_CONTINOUSMOTION;
ELSE Status.MotionState := MC_AXISSTATE_STANDSTILL;
END_IF
Status.ConstantVelocity := __vel <> 0.0 AND __accNow = 0.0;
Status.Accelerating := __accNow * __vel > 0.0;
Status.Decelerating := __accNow * __vel < 0.0;
Status.Operational := __power AND __err = 0;
Status.ControlLoopClosed := __power;
Status.HasJob := __mode <> 0;
Status.HasBeenStopped := __stopped;
Status.InPositionArea := __mode = 0;
Status.InTargetPosition := __mode = 0;
Status.Homed := __homed;
Status.HomingBusy := __mode = 5;
Status.MotionCommandsLocked := __mode = 4;
Status.Moving := __vel <> 0.0;
Status.PositiveDirection := __vel > 0.0;
Status.NegativeDirection := __vel < 0.0;
Status.NotMoving := __vel = 0.0;
Status.PTPmode := TRUE;
Status.OpMode.SimulationAxis := TRUE;
END_ACTION
END_FUNCTION_BLOCK

// Moves every axis by one scan. FirstScan calls this before the programs run.
FUNCTION __FS_PRESCAN_MC : BOOL
VAR
    i : INT;
    dt : LREAL;
END_VAR
dt := UDINT_TO_LREAL(_TaskInfo[1].CycleTime) / 1.0E7;
FOR i := 1 TO __mcAxisCount DO
    __mcAxes[i]^.__Step(dt);
END_FOR
END_FUNCTION

// ───────── the blocks ─────────

FUNCTION_BLOCK MC_Power
${AXIS}
VAR_INPUT
    Enable : BOOL;
    Enable_Positive : BOOL;
    Enable_Negative : BOOL;
    Override : LREAL := 100.0;      // percent
    BufferMode : MC_BufferMode;
    Options : ST_PowerOptions;
END_VAR
VAR_OUTPUT
    Status : BOOL;                  // the axis is ready to move
    Busy : BOOL;
    Active : BOOL;
    Error : BOOL;
    ErrorID : UDINT;
END_VAR
Busy := Enable;
Active := Enable;
IF Override < 0.0 OR Override > 100.0 THEN
    Error := TRUE;
    ErrorID := 16#4B06;             // the override must be 0 to 100
ELSE
    Error := Enable AND Axis.__err <> 0;
    IF Error THEN ErrorID := Axis.__err; ELSE ErrorID := 0; END_IF
END_IF
Axis.__SetPower(Enable, Enable_Positive, Enable_Negative, Override);
Status := Enable AND Axis.__err = 0;
END_FUNCTION_BLOCK

FUNCTION_BLOCK MC_Reset
${AXIS}
VAR_INPUT
    Execute : BOOL;
END_VAR
VAR_OUTPUT
    Done : BOOL;
    Busy : BOOL;
    Error : BOOL;
    ErrorID : UDINT;
END_VAR
VAR
    {attribute 'hide'} _last : BOOL;
END_VAR
IF Execute AND NOT _last THEN
    Axis.__Reset();
    Done := TRUE;
ELSIF NOT Execute THEN
    Done := FALSE;
END_IF
_last := Execute;
END_FUNCTION_BLOCK
${executeBlock({
  name: 'MC_Home',
  inputs: `    Position : LREAL := DEFAULT_HOME_POSITION;
    HomingMode : MC_HomingMode;
    BufferMode : MC_BufferMode;
    Options : ST_HomingOptions;
    bCalibrationCam : BOOL;`,
  start: '_id := Axis.__Home(Position, HomingMode);',
})}${executeBlock({
  name: 'MC_MoveAbsolute',
  inputs: MOVE_INPUTS('Position'),
  start: '_id := Axis.__Start(1, Position, Velocity, Acceleration, Deceleration);',
})}${executeBlock({
  name: 'MC_MoveRelative',
  inputs: MOVE_INPUTS('Distance'),
  start: '_id := Axis.__Start(1, Axis.__pos + Distance, Velocity, Acceleration, Deceleration);',
})}${executeBlock({
  name: 'MC_MoveAdditive',
  inputs: MOVE_INPUTS('Distance'),
  // added to the position the axis was last sent to
  start: 'IF Axis.__mode = 1 THEN _id := Axis.__Start(1, Axis.__target + Distance, Velocity, Acceleration, Deceleration); ELSE _id := Axis.__Start(1, Axis.__pos + Distance, Velocity, Acceleration, Deceleration); END_IF',
})}${executeBlock({
  name: 'MC_MoveVelocity',
  done: 'InVelocity',
  inputs: `    Velocity : LREAL;           // must be above 0; Direction gives the sign
    Acceleration : LREAL;
    Deceleration : LREAL;
    Jerk : LREAL;
    Direction : MC_Direction := MC_Positive_Direction;
    BufferMode : MC_BufferMode;
    Options : ST_MoveOptions;`,
  start: `IF Direction = MC_Positive_Direction THEN
        _id := Axis.__Start(2, Velocity, Velocity, Acceleration, Deceleration);
    ELSIF Direction = MC_Negative_Direction THEN
        _id := Axis.__Start(2, -Velocity, Velocity, Acceleration, Deceleration);
    ELSE
        _id := Axis.__Refuse(16#4B05);          // continuous motion needs a direction
    END_IF`,
  // it never finishes by itself: it runs until another command takes over
  watch: `ELSE
        InVelocity := Axis.__vel = Axis.__target * Axis.__override / 100.0;`,
})}${executeBlock({
  name: 'MC_Stop',
  inputs: `    Deceleration : LREAL;
    Jerk : LREAL;
    Options : ST_MoveOptions;`,
  start: '_id := Axis.__Start(4, 0.0, 0.0, 0.0, Deceleration);',
  // the axis stays in Stopping, and refuses other commands, until Execute is FALSE
  watch: `ELSIF Axis.__mode = 0 OR (Axis.__mode = 4 AND Axis.__vel = 0.0) THEN
        IF Axis.__mode = 0 THEN Busy := FALSE; END_IF
        Done := TRUE; _fresh := TRUE;`,
}).replace('_last := Execute;\nEND_FUNCTION_BLOCK', 'Axis.__KeepStopped(_id, Execute);\n_last := Execute;\nEND_FUNCTION_BLOCK')}${executeBlock({
  name: 'MC_Halt',
  inputs: `    Deceleration : LREAL;
    Jerk : LREAL;
    BufferMode : MC_BufferMode;
    Options : ST_MoveOptions;`,
  start: '_id := Axis.__Start(3, 0.0, 0.0, 0.0, Deceleration);',
})}
FUNCTION_BLOCK MC_Jog
${AXIS}
VAR_INPUT
    JogForward : BOOL;          // moves while this is TRUE
    JogBackwards : BOOL;
    Mode : E_JogMode;
    Position : LREAL;           // the step, for the inching modes
    Velocity : LREAL;
    Acceleration : LREAL;
    Deceleration : LREAL;
    Jerk : LREAL;
END_VAR
VAR_OUTPUT
    Done : BOOL;
    Busy : BOOL;
    Active : BOOL;
    CommandAborted : BOOL;
    Error : BOOL;
    ErrorID : UDINT;
END_VAR
VAR
    {attribute 'hide'} _dir : INT;
    {attribute 'hide'} _want : INT;
    {attribute 'hide'} _id : UDINT;
    {attribute 'hide'} _inching : BOOL;
    {attribute 'hide'} _v : LREAL;
END_VAR
_want := 0;
IF JogForward AND NOT JogBackwards THEN _want := 1; ELSIF JogBackwards AND NOT JogForward THEN _want := -1; END_IF
IF _want <> _dir THEN
    IF _want <> 0 THEN
        Done := FALSE; CommandAborted := FALSE; Error := FALSE; ErrorID := 0;
        _inching := Mode = MC_JOGMODE_INCHING OR Mode = MC_JOGMODE_INCHING_MODULO;
        IF Mode = MC_JOGMODE_STANDARD_SLOW THEN
            _id := Axis.__Start(2, _want * Axis.Simulation.JogVelocitySlow, Axis.Simulation.JogVelocitySlow, 0.0, 0.0);
        ELSIF Mode = MC_JOGMODE_STANDARD_FAST THEN
            _id := Axis.__Start(2, _want * Axis.Simulation.JogVelocityFast, Axis.Simulation.JogVelocityFast, 0.0, 0.0);
        ELSIF _inching THEN
            _id := Axis.__Start(1, Axis.__pos + _want * Position, Velocity, Acceleration, Deceleration);
        ELSE
            _id := Axis.__Start(2, _want * Velocity, Velocity, Acceleration, Deceleration);
        END_IF
        IF _id = 0 THEN
            Busy := FALSE; Error := TRUE; ErrorID := Axis.__refused;
        ELSE
            Busy := TRUE;
        END_IF
    ELSIF Busy AND NOT _inching AND Axis.__cmd = _id THEN
        // let go: come to a stop
        _id := Axis.__Start(3, 0.0, 0.0, 0.0, Deceleration);
    END_IF
    _dir := _want;
END_IF
IF Busy THEN
    IF Axis.__err <> 0 THEN
        Busy := FALSE; Error := TRUE; ErrorID := Axis.__err;
    ELSIF Axis.__cmd <> _id THEN
        Busy := FALSE; CommandAborted := TRUE;
    ELSIF Axis.__mode = 0 THEN
        Busy := FALSE; Done := TRUE;
    END_IF
END_IF
Active := Busy;
END_FUNCTION_BLOCK

FUNCTION_BLOCK MC_SetPosition
${AXIS}
VAR_INPUT
    Execute : BOOL;
    Position : LREAL;
    Mode : BOOL;                // FALSE: this is the new position. TRUE: shift the position by this much
    Options : ST_SetPositionOptions;
END_VAR
VAR_OUTPUT
    Done : BOOL;
    Busy : BOOL;
    Error : BOOL;
    ErrorID : UDINT;
END_VAR
VAR
    {attribute 'hide'} _last : BOOL;
END_VAR
IF Execute AND NOT _last THEN
    Axis.__SetPos(Position, Mode);
    Done := TRUE;
ELSIF NOT Execute THEN
    Done := FALSE;
END_IF
_last := Execute;
END_FUNCTION_BLOCK
${readBlock('MC_ReadActualPosition', '    ErrorID : UDINT;\n    Position : LREAL;', '    Position := Axis.NcToPlc.ActPos;')}${readBlock('MC_ReadActualVelocity', '    ErrorID : UDINT;\n    ActualVelocity : LREAL;', '    ActualVelocity := Axis.NcToPlc.ActVelo;')}${readBlock('MC_ReadAxisError', '    ErrorID : UDINT;\n    AxisErrorID : DWORD;', '    AxisErrorID := Axis.NcToPlc.ErrorCode;')}${readBlock('MC_ReadStatus',
  `    ErrorId : UDINT;\n${STATUS_BOOLS.map(b => `    ${b} : BOOL;`).join('\n')}\n    Status : ST_AxisStatus;`,
  `    Axis.ReadStatus();\n    Status := Axis.Status;\n${STATUS_BOOLS.map(b => `    ${b} := Axis.Status.${b};`).join('\n')}`)}

// ───────── parameters of the axis ─────────
// The simulated axis answers for the positions, velocities and limits it has. A parameter that
// was written is read back as written. Any other parameter reads as 0: there is no NC behind it.

FUNCTION_BLOCK MC_ReadParameter
${AXIS}
VAR_INPUT
    Enable : BOOL;
    ParameterNumber : MC_AxisParameter;
    ReadMode : E_ReadMode := READMODE_ONCE;
END_VAR
VAR_OUTPUT
    Valid : BOOL;
    Busy : BOOL;
    Error : BOOL;
    ErrorID : DWORD;
    Value : LREAL;
END_VAR
Busy := FALSE;
Error := FALSE;
ErrorID := 0;
IF Enable THEN
    IF NOT Valid OR ReadMode = READMODE_CYCLIC THEN Value := Axis.__GetPar(ParameterNumber); END_IF
    Valid := TRUE;
ELSE
    Valid := FALSE;
END_IF
END_FUNCTION_BLOCK

FUNCTION_BLOCK MC_ReadBoolParameter
${AXIS}
VAR_INPUT
    Enable : BOOL;
    ParameterNumber : MC_AxisParameter;
    ReadMode : E_ReadMode := READMODE_ONCE;
END_VAR
VAR_OUTPUT
    Valid : BOOL;
    Busy : BOOL;
    Error : BOOL;
    ErrorID : UDINT;
    Value : BOOL;
END_VAR
Busy := FALSE;
Error := FALSE;
ErrorID := 0;
IF Enable THEN
    IF NOT Valid OR ReadMode = READMODE_CYCLIC THEN Value := Axis.__GetPar(ParameterNumber) <> 0.0; END_IF
    Valid := TRUE;
ELSE
    Valid := FALSE;
END_IF
END_FUNCTION_BLOCK

FUNCTION_BLOCK MC_WriteParameter
${AXIS}
VAR_INPUT
    Execute : BOOL;
    ParameterNumber : MC_AxisParameter;
    Value : LREAL;
END_VAR
VAR_OUTPUT
    Done : BOOL;
    Busy : BOOL;
    Error : BOOL;
    ErrorID : UDINT;
END_VAR
VAR
    {attribute 'hide'} _last : BOOL;
END_VAR
IF Execute AND NOT _last THEN
    Error := NOT Axis.__SetPar(ParameterNumber, Value);
    IF Error THEN ErrorID := 16#4B06; ELSE ErrorID := 0; END_IF
    Done := NOT Error;
ELSIF NOT Execute THEN
    Done := FALSE; Error := FALSE; ErrorID := 0;
END_IF
Busy := FALSE;
_last := Execute;
END_FUNCTION_BLOCK

FUNCTION_BLOCK MC_WriteBoolParameter
${AXIS}
VAR_INPUT
    Execute : BOOL;
    ParameterNumber : MC_AxisParameter;
    Value : BOOL;
END_VAR
VAR_OUTPUT
    Done : BOOL;
    Busy : BOOL;
    Error : BOOL;
    ErrorID : UDINT;
END_VAR
VAR
    {attribute 'hide'} _last : BOOL;
END_VAR
IF Execute AND NOT _last THEN
    Error := NOT Axis.__SetPar(ParameterNumber, BOOL_TO_LREAL(Value));
    IF Error THEN ErrorID := 16#4B06; ELSE ErrorID := 0; END_IF
    Done := NOT Error;
ELSIF NOT Execute THEN
    Done := FALSE; Error := FALSE; ErrorID := 0;
END_IF
Busy := FALSE;
_last := Execute;
END_FUNCTION_BLOCK

// Which drive, encoder and NC axis stand behind the axis: here a simulated encoder and a continuous axis.
FUNCTION_BLOCK MC_ReadDriveAddress
${AXIS}
VAR_INPUT
    Execute : BOOL;
END_VAR
VAR_OUTPUT
    Done : BOOL;
    Busy : BOOL;
    Error : BOOL;
    ErrorID : DWORD;
    DriveAddress : ST_DriveAddress;
END_VAR
VAR
    {attribute 'hide'} _last : BOOL;
END_VAR
IF Execute AND NOT _last THEN
    DriveAddress.NcAxisId := 1;
    DriveAddress.NcAxisType := NcAxisType_Continious;
    DriveAddress.NcEncoderId := 1;
    DriveAddress.NcEncoderType := NcEncoderType_Simulation;
    DriveAddress.NcDriveId := 1;
    Done := TRUE;
ELSIF NOT Execute THEN
    Done := FALSE;
END_IF
Busy := FALSE;
_last := Execute;
END_FUNCTION_BLOCK

// ───────── a move to a position within one turn ─────────
// The turn is 360. In the positive or negative direction Position may be more than that: each
// further 360 is a full turn on top. A target that is where the axis stands gives no motion.
${executeBlock({
  name: 'MC_MoveModulo',
  inputs: `    Position : LREAL;
    Velocity : LREAL;
    Acceleration : LREAL;
    Deceleration : LREAL;
    Jerk : LREAL;
    Direction : MC_Direction := MC_Shortest_Way;
    BufferMode : MC_BufferMode;
    Options : ST_MoveOptions;`,
  vars: `    {attribute 'hide'} _q : LINT;
    {attribute 'hide'} _cur : LREAL;
    {attribute 'hide'} _want : LREAL;
    {attribute 'hide'} _turns : LREAL;
    {attribute 'hide'} _d : LREAL;`,
  start: `_q := LREAL_TO_LINT(Axis.__pos / 360.0); IF LINT_TO_LREAL(_q) > Axis.__pos / 360.0 THEN _q := _q - 1; END_IF
    _cur := Axis.__pos - LINT_TO_LREAL(_q) * 360.0;
    _q := LREAL_TO_LINT(ABS(Position) / 360.0); IF LINT_TO_LREAL(_q) > ABS(Position) / 360.0 THEN _q := _q - 1; END_IF
    _want := ABS(Position) - LINT_TO_LREAL(_q) * 360.0;
    _turns := LINT_TO_LREAL(_q) * 360.0;
    _d := _want - _cur;
    IF Position < 0.0 OR (Direction = MC_Shortest_Way AND Position >= 360.0) THEN
        _id := Axis.__Refuse(16#4B06);          // no negative target, and no full turns on the shortest way
    ELSIF Direction = MC_Positive_Direction THEN
        IF _d < 0.0 THEN _d := _d + 360.0; END_IF
        _id := Axis.__Start(1, Axis.__pos + _d + _turns, Velocity, Acceleration, Deceleration);
    ELSIF Direction = MC_Negative_Direction THEN
        IF _d > 0.0 THEN _d := _d - 360.0; END_IF
        _id := Axis.__Start(1, Axis.__pos + _d - _turns, Velocity, Acceleration, Deceleration);
    ELSIF Direction = MC_Shortest_Way THEN
        IF _d > 180.0 THEN _d := _d - 360.0; ELSIF _d < -180.0 THEN _d := _d + 360.0; END_IF
        _id := Axis.__Start(1, Axis.__pos + _d, Velocity, Acceleration, Deceleration);
    ELSE
        _id := Axis.__Refuse(16#4B05);
    END_IF`,
})}
// ───────── torque ─────────
// The simulated axis has no load and no motor, so there is no torque to control. What this block
// does: the axis runs at the velocity limit in the direction of the torque (it stands still when no
// limit is given), and InTorque comes after the time the ramp would take.
FUNCTION_BLOCK MC_TorqueControl
${AXIS}
VAR_INPUT
    Execute : BOOL;
    ContinuousUpdate : BOOL;
    Relative : BOOL;
    Torque : LREAL;
    TorqueRamp : LREAL;
    VelocityLimitHigh : LREAL;
    VelocityLimitLow : LREAL;
    BufferMode : MC_BufferMode;
    Options : ST_TorqueControlOptions;
END_VAR
VAR_OUTPUT
    InTorque : BOOL;
    Busy : BOOL;
    Active : BOOL;
    CommandAborted : BOOL;
    Error : BOOL;
    ErrorID : UDINT;
END_VAR
VAR
    {attribute 'hide'} _last : BOOL;
    {attribute 'hide'} _id : UDINT;
    {attribute 'hide'} _v : LREAL;
    {attribute 'hide'} _ramp : TON;
END_VAR
IF Execute AND NOT _last THEN
    InTorque := FALSE; CommandAborted := FALSE; Error := FALSE; ErrorID := 0;
    IF Torque >= 0.0 THEN _v := VelocityLimitHigh; ELSE _v := VelocityLimitLow; END_IF
    IF ABS(_v) > 0.0 THEN
        _id := Axis.__Start(2, _v, ABS(_v), 0.0, 0.0);
    ELSE
        _id := Axis.__Start(3, 0.0, 0.0, 0.0, 0.0);
    END_IF
    IF _id = 0 THEN
        Busy := FALSE; Error := TRUE; ErrorID := Axis.__refused;
    ELSE
        Busy := TRUE;
    END_IF
    _ramp(IN := FALSE);
END_IF
IF Busy THEN
    IF Axis.__err <> 0 THEN
        Busy := FALSE; InTorque := FALSE; Error := TRUE; ErrorID := Axis.__err;
    ELSIF ABS(_v) > 0.0 AND Axis.__cmd <> _id THEN
        Busy := FALSE; InTorque := FALSE; CommandAborted := TRUE;
    ELSE
        IF TorqueRamp > 0.0 THEN
            _ramp(IN := TRUE, PT := LREAL_TO_TIME(ABS(Torque) / TorqueRamp * 1000.0));
            InTorque := _ramp.Q;
        ELSE
            InTorque := TRUE;
        END_IF
    END_IF
END_IF
Active := Busy;
_last := Execute;
END_FUNCTION_BLOCK

// ───────── Tc2_MC2_Drive ─────────
// Resets the drive (S-0-0099). Here: what MC_Reset does to the simulated axis.
FUNCTION_BLOCK FB_SoEReset
VAR_INPUT
    NetId : T_AmsNetId := '';
    Execute : BOOL;
    Timeout : TIME := T#10S;
END_VAR
${AXIS}
VAR_OUTPUT
    Busy : BOOL;
    Error : BOOL;
    AdsErrId : UINT;
    SercosErrId : UINT;
END_VAR
VAR
    {attribute 'hide'} _last : BOOL;
END_VAR
IF Busy THEN
    Busy := FALSE;
    Axis.__Reset();
ELSIF Execute AND NOT _last THEN
    Busy := TRUE;
    Error := FALSE;
    AdsErrId := 0;
    SercosErrId := 0;
END_IF
_last := Execute;
END_FUNCTION_BLOCK
`
