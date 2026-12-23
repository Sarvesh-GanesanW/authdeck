package dev.authdeck.transfer

import android.app.job.JobParameters
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class JobStopTest {
  @Test fun `each Android stop maps to the contract's pause reason`() {
    assertNull(pauseReasonForStop(JobParameters.STOP_REASON_CANCELLED_BY_APP))
    assertEquals(PauseReason.PERSON, pauseReasonForStop(JobParameters.STOP_REASON_USER))
    assertEquals(PauseReason.NETWORK, pauseReasonForStop(JobParameters.STOP_REASON_CONSTRAINT_CONNECTIVITY))
    assertEquals(PauseReason.BACKGROUND_LIMIT, pauseReasonForStop(JobParameters.STOP_REASON_QUOTA))
    assertEquals(PauseReason.BACKGROUND_LIMIT, pauseReasonForStop(JobParameters.STOP_REASON_SYSTEM_PROCESSING))
  }

  @Test fun `the stop log line carries only the raw reason and the state`() {
    assertEquals("job stopped: stopReason=10 state=running", jobStopLogLine(10, TransferState.RUNNING))
    assertEquals("job stopped: stopReason=13 state=unknown", jobStopLogLine(13, null))
  }
}
