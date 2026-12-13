import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";

export default buildModule("WeeklyYacht", (m) => {
  const yacht = m.contract("WeeklyYachtVrf", [
    m.getParameter("duration", 7 * 24 * 60 * 60),
    m.getParameter("cutoff", 60 * 60),
    m.getParameter("vrfSettings"),
    m.getParameter("players"),
  ]);
  return { yacht };
});
