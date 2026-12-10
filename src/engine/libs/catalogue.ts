// Names that belong to well-known libraries FirstScan does not include (or includes only in
// part). Used to make the message for an unknown name say where the name comes from, instead
// of leaving the reader to wonder whether they mistyped it.

interface Home { library: string; partly?: boolean; notBeckhoff?: boolean; /** Said in place of the usual sentence. */ note?: string }

const PATTERNS: [RegExp, Home][] = [
  [/^tc_events$/, { library: 'Tc3_EventLogger', note: ' It holds the event classes of the TwinCAT project, which are kept in its .tsproj and .tmc files. The firstscan command reads them from there, and found none next to this project' }],
  [/^(_?internals_tco|tco|itco|etco)/, { library: 'TcOpen (the TcoCore family of open-source libraries)', notBeckhoff: true }],
  [/^(fb_socket|fb_clientserverconnection$|fb_serverclientconnection$|fb_tlssocket|t_hsocket$|t_hserver$|e_socket|esocket_|eaccept_|f_createserverhnd$|hsocket_to_string$|st_tls|st_sockaddr|tcpads_|connect_mode_|default_tls|listen_mode_)/, { library: 'Tc2_TcpIp (TF6310, TCP/IP)', partly: true }],
  [/^(fb_iot|tciotmqtt|st_iot|e_iot)/, { library: 'Tc3_IotBase (TF6701, MQTT and other IoT protocols)', partly: true }],
  [/^(fb_json|fb_xml|fb_jwt|sjsonvalue$|sxmlnode$|sxmlattribute$|sxmliterator$|ejsonvalue|sjsoniterator$)/, { library: 'Tc3_JsonXml', partly: true }],
  [/^(fb_tcmessage|fb_tcalarm|fb_tcsourceinfo|fb_tcevent|fb_tcarguments|fb_listenerbase|fb_requesteventtext|fb_asyncstrresult|tcevententry$|tceventseverity$|tceventconfirmationstate$|tc_events$|tc_event_classes$|i_tcmessage$|i_tcarguments$|i_tcsourceinfo$|i_tceventbase$)/, { library: 'Tc3_EventLogger', partly: true }],
  [/^(fb_ctrl_|e_ctrl_|st_ctrl_|ectrl_)/, { library: 'Tc2_ControllerToolbox (TF4100, controller toolbox)' }],
  [/^(sysfile|sysdir|rts_iec_|rts_invalid_)/, { library: 'SysFile and SysDir', note: ' It belongs to the system libraries SysFile and SysDir. FirstScan has its own version of the file functions, but not of this' }],
  [/^(fb_testcase|fb_testprep|itctestpreparation$|f_calltestcontroller$)/, { library: 'Tc3_PlcTestFramework (TF1140, test framework)', partly: true }],
  [/^(fb_soe|fb_coe|st_soe_|st_ax5000|e_soe_|e_ax5000)/, { library: 'Tc2_MC2_Drive', partly: true }],
  [/^(fb_ec|st_ec|e_ec|f_convslavestatetostring$|f_ecgetlinklasterror)/, { library: 'Tc2_EtherCAT', partly: true }],
  [/^(fb_mb|fb_modbus|modbusrtu|st_mb)/, { library: 'Tc2_ModbusSrv or Tc2_ModbusRTU (TF6250, TF6255, Modbus)' }],
  [/^(seriallinecontrol|sendstring|receivestring|sendbyte$|receivebyte$|senddata$|receivedata$|clearcombuffer$|combuffer$|comserialconfig$|el6in|el6out|kl6)/, { library: 'Tc2_SerialCom (TF6340, serial communication)' }],
  [/^(ua_|fb_opcua|st_ua|e_ua|uaha)/, { library: 'Tc3_PLCopen_OpcUa (TF6100, OPC UA)', partly: true }],
  [/^(fb_sql|fb_plcdb|fb_nosql|fb_db|t_dbcolumncfg$|st_dbcolumncfg$)/, { library: 'Tc3_Database (TF6420, database server)' }],
  [/^(mc_|axis_ref|st_mc|e_mc|nctoplc_|plctonc_|st_axis|st_gear|st_cam|st_phasing|st_touchprobe|st_superposition)/, { library: 'Tc2_MC2', partly: true }],
  [/^(fb_file|fb_eof$|fb_createdir$|fb_removedir$|ads(read|write|rdwrt|rdstate|wrtctl|rddevinfo)(ex)?$|adslogevent|adsclearevents$|nt_(shutdown|reboot|startprocess|abortshutdown|setlocaltime|settimetortctime)$|fb_pcwatchdog|fb_adsreadwritelist$|fw_|f_cmplibversion$|f_getstructmembersalignment$|f_iecgettaskidx|analyzeexpression|setbit32$|csetbit32$|getbit32$|clearbit32$|drand$|osversion|fb_simpleadslogevent$|fb_readadssymbyname|fb_writeadssymbyname|fb_writebooloncommand)/, { library: 'Tc2_System', partly: true }],
  [/^(fb_mem|fb_csv|fb_bufferedtextfilewriter|fb_textfileringbuffer|fb_enumfind|fb_enumstring|fb_getadaptersinfo|fb_gethostname|fb_gethostaddrbyname|fb_gettimezoneinformation|fb_settimezoneinformation|fb_reg|fb_writepersistentdata|writepersistentdata$|fb_hashtablectrl|fb_linkedlistctrl|fb_formatstring2$|fb_scopeservercontrol|fb_dbgoutputctrl|fb_addroutedrv|fb_removeroutedrv|fb_filetimetotztime|fb_tzspecificlocaltimetosystemtime|fb_systemtimetotzspecificlocaltime|fb_translate|fb_localsystemtime|fb_getroutertatusinfo|fb_blinkcode|fb_amslogger|fb_basicpid|fb_stringringbuffer|dcf77_|nt_gettime|nt_set|rtc|data_to_hexstr|concat2$|find2$|f_swapreal|f_crc|f_checksum|f_data_to|f_arg|f_get(dayofweek|doyofyearmonthday|weekoftheyear|monthofyear|maxmonthdays|floatrec|versiontcutilities)|f_tolcase|f_toucase|f_ltrim|f_rtrim|f_formatargtostr|f_bigtype|f_pvoid|f_huge|f_uhuge|f_large|f_ularge|f_stringex|uint64|int64|ularge_integer|large_integer|t_ularge_integer$|t_large_integer$|t_huge_integer$|t_uhuge_integer$|t_arg$|e_argtype$|timestruct$|t_filetime|otstruct$|profiler|e_timezoneid|st_timezoneinformation$|e_hashprefixtypes|e_enumcmdtype|eenumcmd_|e_typefieldparam|e_persistentmode|e_mib_|st_ipadapter|max_adapter_|e_routetransporttype|st_amsrouter|e_amsloggermode|wordarr_|isfinite$|pmoc|wide|wsl|wconcat|wstring_to|string_to_wstring|utf8|stringarr|f_yearisleapyear|deg_to_rad|rad_to_deg|bcd_to_dec|dec_to_bcd|host_to_be|be(16|32|64|128)_to_host|(byte|word|dword|lword)arr_to|(byte|word|dword|lword)_to_(hex|dec|bin|oct)str|lreal_to_fmtstr|(systemtime|filetime|filetime64|dt|string|time|otstruct)_to_(systemtime|filetime|filetime64|dt|string|time|otstruct)$)/, { library: 'Tc2_Utilities', partly: true }],
  [/^(itc|fw_objmgr|tcbasemodule|f_getmappingstatus|f_getmappingpartialstatus|itcunknown_to_pvoid|pvoid_to_itcunknown|e_hresultadserr|f_gettaskinterfacepointer|fb_tctaskparameter)/, { library: 'Tc3_Module' }],
  [/^(fb_ba_|e_ba_|st_ba_|t_ba_|f_ba_|i_ba_|txtevent_|fb_dali|fb_knx|fb_bacnet|fb_mbus|fb_enocean|fb_smi|fb_dmx|fb_roomcontrol|fb_hvac|e_hvac|st_hvac)/, { library: 'one of the building-automation libraries (TF8xxx)' }],
  [/^(fb_pmi|fb_pwrmon|fb_cma_|fb_cm_|fb_alg_|fb_ana_|fb_fir|fb_iir|fb_flt_)/, { library: 'one of the measurement and filter libraries (power monitoring, condition monitoring, analytics, filter)' }],
  [/^(fb_vn_|itcvn|f_vn_|etcvn|fb_bv_)/, { library: 'Tc3_Vision (TF7xxx)' }],
  [/^(fb_hyd|fb_mcth|axis_ref_bkplcmc$)/, { library: 'Tc2_Hydraulics (TF5810)' }],
  [/^(fb_testcasebase$|tc3_plctestframework$|f_calltestcontroller$)/, { library: 'a test framework other than TcUnit', notBeckhoff: true }],
]

/** A sentence about where an unknown name comes from, or an empty string. Starts with a space. */
export function libraryHint(name: string): string {
  const n = name.toLowerCase()
  for (const [re, home] of PATTERNS) {
    if (!re.test(n)) continue
    if (home.note) return home.note
    // not built in, but open source: the command line compiles such a library with the project when it finds it
    if (home.notBeckhoff) return ` It comes from ${home.library}. The firstscan command compiles such a library together with your project when the library's own project is in the same repository`
    return home.partly
      ? ` It belongs to Beckhoff's ${home.library} library. FirstScan has its own version of parts of that library, but not of this`
      : ` It belongs to Beckhoff's ${home.library} library, which FirstScan does not include`
  }
  return ''
}
