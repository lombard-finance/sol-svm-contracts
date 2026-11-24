use anchor_lang::prelude::*;
use anchor_lang::solana_program::{
    instruction::Instruction,
    program::{get_return_data, invoke_signed},
};

use crate::events::MockCcipV2Executed;

/// Generic CCIP v2 trampoline: forwards a pre-built token-pool instruction (data + remaining
/// accounts), re-marking this mock's router/offramp PDAs as signers, as the real programs would.
#[derive(Accounts)]
pub struct ExecuteV2Context<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    /// CHECK: the token pool program the instruction is forwarded to
    pub token_pool: UncheckedAccount<'info>,
    /// CHECK: router-onramp / offramp token-pools signer PDA
    #[account(
        seeds = [b"external_token_pools_signer", token_pool.key().as_ref()],
        bump,
    )]
    pub cpi_signer: UncheckedAccount<'info>,
    /// CHECK: CCV signer PDA, used for verifier calls (start_verification_at_source, verify)
    #[account(
        seeds = [b"ccv_signer", token_pool.key().as_ref()],
        bump,
    )]
    pub ccv_signer: UncheckedAccount<'info>,
}

pub fn execute_v2<'info>(
    ctx: Context<'info, ExecuteV2Context<'info>>,
    data: Vec<u8>,
) -> Result<()> {
    let cpi_signer = ctx.accounts.cpi_signer.key();
    let ccv_signer = ctx.accounts.ccv_signer.key();

    let mut accounts = Vec::with_capacity(ctx.remaining_accounts.len());
    let mut account_infos = Vec::with_capacity(ctx.remaining_accounts.len());
    ctx.remaining_accounts.iter().for_each(|a| {
        let is_signer = a.key() == cpi_signer || a.key() == ccv_signer;
        accounts.push(match a.is_writable {
            true => AccountMeta::new(a.key(), is_signer),
            false => AccountMeta::new_readonly(a.key(), is_signer),
        });
        account_infos.push(a.to_account_info());
    });

    let ix = Instruction {
        program_id: ctx.accounts.token_pool.key(),
        accounts,
        data,
    };

    let cpi_signer_seeds: &[&[u8]] = &[
        b"external_token_pools_signer",
        ctx.accounts.token_pool.key.as_ref(),
        &[ctx.bumps.cpi_signer],
    ];
    let ccv_signer_seeds: &[&[u8]] = &[
        b"ccv_signer",
        ctx.accounts.token_pool.key.as_ref(),
        &[ctx.bumps.ccv_signer],
    ];

    invoke_signed(&ix, &account_infos, &[cpi_signer_seeds, ccv_signer_seeds])?;

    let return_data = get_return_data().map(|(_, d)| d).unwrap_or_default();
    emit!(MockCcipV2Executed { return_data });
    Ok(())
}
