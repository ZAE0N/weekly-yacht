import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";

export default buildModule("WeeklyYachtDemo", (m) => {
  const yacht = m.contract("WeeklyYachtVrf", [
    m.getParameter("duration", 60 * 60),
    m.getParameter("cutoff", 10 * 60),
    m.getParameter("vrfSettings"),
    m.getParameter("players"),
  ]);
  return { yacht };
});
