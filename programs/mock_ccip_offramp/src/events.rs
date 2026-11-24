use anchor_lang::prelude::*;

#[event]
pub struct MockCcipOnrampCompleted {
    pub bridge_data: Vec<u8>,
}

#[event]
pub struct MockCcipV2Executed {
    pub return_data: Vec<u8>,
}
