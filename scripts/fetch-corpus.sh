#!/bin/sh
# Download public TwinCAT projects to test the parser and compiler against real code.
# They are not part of this repository; see each project for its own licence.
set -e
mkdir -p corpus && cd corpus
for r in Beckhoff/TF6310_Samples Beckhoff/Tc3JsonXml_Samples Beckhoff/TF6701_Samples Beckhoff/EL34xx_Sample \
         Beckhoff/TF1140_Sample Beckhoff/TF6100_Samples Beckhoff/Tc3Eventlogger_Samples \
         Beckhoff/TF8040_Building_Automation_Samples tcunit/TcUnit TcOpenGroup/TcOpen; do
  d=$(basename "$r")
  [ -d "$d" ] || git clone --quiet --depth 1 "https://github.com/$r.git" "$d"
done
echo "Corpus ready in $(pwd)"
