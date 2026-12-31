import React, { useContext, useState } from "react";
import CommonContainer from "../../components/CommonLayout/CommonContainer";
import SecondarySummaryOverview from "../../components/ControlTower/WatchTower/SecondarySummaryOverview";
import SecondaryDailyTracking from "../../components/ControlTower/WatchTower/SecondaryDailyTracking";
import { FilterContext } from "../../utils/FilterContext";

export default function SecondarySummaryPage() {
  const filterCtx = useContext(FilterContext) || {};
  const { timeStart, timeEnd } = filterCtx;
  const [overviewFilters, setOverviewFilters] = useState({});

  return (
    <CommonContainer title="Secondary Summary" hideFilters={true}>
      <SecondarySummaryOverview onFiltersChange={setOverviewFilters} />
      <SecondaryDailyTracking 
        timeStart={timeStart}
        timeEnd={timeEnd}
        filters={overviewFilters}
      />
    </CommonContainer>
  );
}
